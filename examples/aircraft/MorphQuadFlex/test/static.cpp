// Fixed-body regression for C-frame dynamics and moving-hub aerodynamics.
#include "FGFDMExec.h"
#include <array>
#include <cstdio>
#include <string>
#include <cmath>

int main(int argc, char **argv)
{
    if (argc != 2) return 1;
    JSBSim::FGFDMExec f;
    f.SetDebugLevel(0);
    f.SetRootDir(SGPath(argv[1]));
    f.SetAircraftPath(SGPath("aircraft"));
    f.SetEnginePath(SGPath("engine"));
    f.SetSystemsPath(SGPath("systems"));
    f.Setdt(.0025);
    if (!f.LoadModel("MorphQuadFlex")) return 2;
    f.SetPropertyValue("ic/h-sl-ft",2050);
    if (!f.RunIC()) return 3;
    f.SetHoldDown(true);
    f.SetPropertyValue("fcs/gimbal-command-error-deg",0);
    for (int i=0; i<4; i++) f.SetPropertyValue("fcs/hil-control["+std::to_string(i)+"]",.47);
    for (int k=0; k<1800; k++) if (!f.Run()) return 4;
    for (int i=0; i<4; i++) {
        auto read=[&](const std::string &key){
            return f.GetPropertyValue("fcs/cframe/"+key+"["+std::to_string(i)+"]");
        };
        const double disp=read("bend-m"), twist=read("twist-rad"), norm=read("g-normal");
        const double T=read("pair-n"), h=read("first-kgm");
        const double d0=(.65*norm-T)/read("k"), phi=h*norm/read("kt");
        printf("M%d h=%.6f d=%.5f mm expected=%.5f mm twist=%.6f deg expected=%.6f deg\n",
               i+1,h,1000*disp,1000*d0,twist*180/M_PI,phi*180/M_PI);
        if (!std::isfinite(disp+twist+d0+phi) || std::abs(disp-d0)>1e-6 || std::abs(twist-phi)>1e-6
            || std::abs(h-(i<2?-.01672:.01672))>1e-7 || !(T>10.)) return 5;
    }

    const auto set_gimbals = [&](double alpha, double beta, double wake) {
        // Reload the initial state so battery discharge is the same at every pose.
        f.ResetToInitialConditions(0);
        f.SetHoldDown(true);
        f.SetPropertyValue("fcs/gimbal-command-error-deg", 0);
        f.SetPropertyValue("fcs/cframe/flex", 0);
        f.SetPropertyValue("fcs/cframe/reaction", 0);
        f.SetPropertyValue("propulsion/rotor-wake-strength-norm", wake);
        for (int i = 0; i < 4; ++i) {
            f.SetPropertyValue("fcs/hil-control[" + std::to_string(i) + "]", .47);
            f.SetPropertyValue("fcs/hil-control[" + std::to_string(4 + 2*i) + "]", alpha/160);
            f.SetPropertyValue("fcs/hil-control[" + std::to_string(5 + 2*i) + "]", beta/160);
        }
        for (int k = 0; k < 1350; ++k) if (!f.Run()) return false;
        return true;
    };
    const auto rotor = [&](int index, const std::string& key) {
        return f.GetPropertyValue("propulsion/engine[" + std::to_string(index) + "]/" + key);
    };
    const auto pair_thrust = [&](int index) {
        return f.GetPropertyValue("fcs/cframe/pair-n[" + std::to_string(index) + "]");
    };

    const double wake_strength = f.GetPropertyValue("propulsion/rotor-wake-strength-norm");
    if (!set_gimbals(0, 0, 0)) return 4;
    const double reference_thrust = pair_thrust(0);

    // Both gimbals can rotate the shaft a quarter turn. Check the disk
    // separation vector and co-axial interaction on each side of that point.
    for (const auto angles : {std::array<double, 2>{89.99, 0}, {90, 0}, {90.01, 0},
                              {-90, 0}, {0, 89.99}, {0, 90}, {0, 90.01}, {0, -90}, {110, -22}}) {
        if (!set_gimbals(angles[0], angles[1], 0)) return 4;
        const double a = angles[0]*M_PI/180, b = angles[1]*M_PI/180;
        const double gap = .055/0.0254;
        const std::array<double, 3> expected{-gap*sin(a)*cos(b), gap*sin(b), gap*cos(a)*cos(b)};
        for (int i = 0; i < 4; ++i) {
            int axis = 0;
            for (const std::string field : {"x-position", "y-position", "z-position"}) {
                const double actual = rotor(2*i, field) - rotor(2*i+1, field);
                if (!(std::abs(actual - expected[axis++]) < 1e-5)) return 6;
            }
            // With cross-arm wake disabled, rotating a stationary pair at
            // constant duty should leave the installed thrust nearly constant.
            if (!(std::abs(pair_thrust(i) - reference_thrust) < .02)
                || !(rotor(2*i+1, "coaxial-axial-inflow-fps") > 0)
                || !(rotor(2*i, "coaxial-axial-inflow-fps") > 0)) {
                printf("M%d alpha=%.2f beta=%.2f thrust=%.5f N, expected %.5f N\n",
                       i+1, angles[0], angles[1], pair_thrust(i), reference_thrust);
                return 7;
            }
        }
        printf("alpha=%.2f beta=%.2f, gap 55 mm, M1 thrust=%.5f N\n",
               angles[0], angles[1], pair_thrust(0));
    }

    // The live disk positions must preserve the upstream and downstream
    // ordering for each sign of pitch and roll.
    if (!(wake_strength > 0)) return 8;
    for (const auto angles : {std::array<double, 2>{90, 0}, {-90, 0}, {0, 90}, {0, -90}}) {
        if (!set_gimbals(angles[0], angles[1], wake_strength)) return 4;
        for (int i = 0; i < 4; ++i) {
            const bool downstream = angles[0] != 0 ? ((i >= 2) == (angles[0] > 0))
                                                     : ((i == 1 || i == 2) == (angles[1] > 0));
            for (int j = 0; j < 2; ++j) {
                const double inflow = rotor(2*i+j, "wake-axial-inflow-fps");
                if (!(downstream ? inflow > 0 : std::abs(inflow) < 1e-6)) return 8;
            }
        }
    }
    puts("PASS: hub geometry, continuous coaxial thrust and cross-arm wake direction");
}
