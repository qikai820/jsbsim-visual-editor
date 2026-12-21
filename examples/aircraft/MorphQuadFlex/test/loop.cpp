// Offline 6DOF JSBSim, PX4 position, attitude, rate and MorphQuad allocation.
// No MAVLink, board or actuator output. Input target only, no trajectory replay of measured states.
#include "FGFDMExec.h"
#include <array>
#include <algorithm>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <cmath>
#include <string>
#include <vector>
#include "host_stubs.hpp"
#include <mathlib/math/filter/NotchFilter.hpp>
#include <mathlib/math/filter/LowPassFilter2p.hpp>

static float option(const char *key, float fallback)
{
    return std::getenv(key) ? std::strtof(std::getenv(key), nullptr) : fallback;
}

struct Target {float bank, rate, accel;};
static Target target(double time, const std::vector<Target> &samples)
{
    const float sign=option("SIGN",1);
    const float first=samples.front().bank;
    const float stop=option("TARGET",0);
    if (time < 10 || std::getenv("TARGET")) {
        const double period = std::getenv("TARGET") ? 10 : 8;
        const double u=std::clamp((time-2)/period,0.,1.);
        const double angle=sign*(std::getenv("TARGET") ? math::radians(stop) : first);
        return {float(angle*u*u*u*(10+u*(-15+6*u))),float(angle*30*u*u*(1-u)*(1-u)/period),
                float(angle*60*u*(1-u)*(1-2*u)/(period*period))};
    }
    const auto k=std::lround((time-10)*50);
    if (k >= int(samples.size())) return {sign*samples.back().bank,0,0};
    Target ref=samples[k];
    return {sign*ref.bank,sign*ref.rate,sign*ref.accel};
}

int main(int argc,char **argv)
{
    if(argc!=3) return 2;
    std::vector<Target> track;
    std::ifstream file(argv[2]);
    Target r{};
    while(file >> r.bank >> r.rate >> r.accel) track.push_back(r);
    if (track.size()!=451) return 3;

    const int steps=std::lround(option("SUBSTEPS",1));
    if (steps<1 || steps>8) return 4;
    constexpr float dt=.0025f, deg=180/M_PI;
    JSBSim::FGFDMExec js;
    js.SetDebugLevel(0);
    js.SetRootDir(SGPath(argv[1]));
    js.SetAircraftPath(SGPath("aircraft"));
    js.SetSystemsPath(SGPath("systems"));
    js.SetEnginePath(SGPath("engine"));
    js.Setdt(.0025/steps);
    const bool orig=option("ORIGINAL",0);
    if (!js.LoadModel(orig ? "MorphQuad" : "MorphQuadFlex")) return 5;
    auto set=[&](const std::string &key,double value){ js.SetPropertyValue(key,value); };
    auto read=[&](const std::string &key){ return float(js.GetPropertyValue(key)); };
    set("ic/terrain-elevation-ft",1911.318897637795);
    set("ic/h-sl-ft",2040.);
    set("ic/lat-gc-deg",30.);
    set("ic/long-gc-deg",110.);
    if (!js.RunIC()) return 6;
    set("fcs/gimbal-command-error-deg",option("NOISE",1));
    if (!orig) {
        set("fcs/cframe/flex",option("FLEX",1));
        set("fcs/cframe/reaction",option("REACTION",1));
        set("fcs/cframe/servo-kg",.080);
        set("fcs/cframe/opposite-kg",.080-option("OFFSET",.08));
        set("fcs/cframe/inertia",option("INERTIA",1));
        set("fcs/cframe/j-kgm2",option("JFRAME",.01));
        set("fcs/cframe/moving-kg",option("MFRAME",.65));
        set("fcs/cframe/bend-npm",2450*option("STIFF",1));
        set("fcs/cframe/twist-nmprad",107*option("STIFF",1));
        set("fcs/cframe/bend-zeta",option("ZETA",.06));
        set("fcs/cframe/twist-zeta",option("ZETA",.06));
        set("fcs/cframe/twist-prestress",.00105*option("PRELOAD",1));
        set("fcs/cframe/bend-prestress",.00203*option("PRELOAD",1));
    }
    alpha_travel_deg=beta_travel_deg=servo_limit_deg=160;
    use_hil_calibration=true;
    motor_tau=option("MOTTAU",0);
    side_allocation=option("SIDE",0);
    side_servo_tau=option("SIDETAU",.035f);
    ActuatorEffectivenessMorphQuad allocation(nullptr);
    ActuatorEffectiveness::ActuatorVector output{}, minimum{}, maximum{};
    for(int i=0;i<16;i++){minimum(i)=i<4?0.f:-1.f; maximum(i)=1.f;}
    // Spin up pinned, then release in free flight, with equal initial commands.
    js.SetHoldDown(true);
    for(int i=0;i<4;i++) {
        output(i)=option("TRIM",.47f);
        set("fcs/hil-control["+std::to_string(i)+"]",output(i));
    }
    for(int k=0;k<800*steps;k++) if(!js.Run()) return 7;
    js.SetHoldDown(false);
    allocation.updateSetpointAfterSlew(dt,0,output,true);

    VectorPosition pos;
    pos.setVectorAirframe(16);
    pos.setMulticopterFallback(false);
    pos.setPositionGains({.95f,.95f,1});
    pos.setVelocityGains({1.4f,1.4f,2.f},{.4f,.4f,2.f},{.1f,.1f,0});
    pos.setVelocityLimits(12.f,3.f,1.5f);
    pos.setThrustLimits(.05f,1.f);
    pos.setHorizontalThrustMargin(.3f);
    pos.setHoverThrust(option("HOVER",.35));
    pos.setTiltLimit(math::radians(20.f));
    pos.setHorizontalOutputNotch(option("XYNOTCH",15.2f),.02f);
    pos.setAllocationAntiWindupGain(1.f);
    VectorAttitude att;
    att.setFullAttitude(true);
    att.setProportionalGain({4,4,1},1);
    att.setRateLimit(Vector3f(160,160,90)/deg);
    VectorRateCore rate;
    rate.setPidGains({.25f,.3f,.28f},{.2f,.2f,.1f},{.003f,.003f,0});
    rate.setIntegratorLimit({.3f,.3f,.3f});
    rate.setFeedForwardGain({0,0,.0002f});
    math::NotchFilter<float> n0[3], n1[3];
    math::LowPassFilter2p<float> lp[3];
    const bool hil=option("HILFILTER",0);
    for(int i=0;i<3;i++){
        n0[i].setParameters(400,22,10); n1[i].setParameters(400,15,6);
        lp[i].set_cutoff_frequency(400,hil?40:25);
    }
    const int servoPeriod=std::max(1,int(option("PWM",4)));
    const float dAlpha=dt/(dt+1.f/(2*M_PI_F*20));
    const float vAlpha=.02f/(.02f+1.f/(2*M_PI_F*5));
    Vector3f p{}, vOld{}, acc{}, bodyRate{}, dRate{}, rateSP{}, force{}, shortfall{};
    const Vector3f scale(.0182f,.0260f,.0384f);
    Vector3f omegaFF{}, accelFF{};
    std::cout<<std::setprecision(9);
    std::cout<<"t,bank,roll,pitch,yaw,p_raw,p,q,r,p_sp,q_sp,r_sp,p_error,px,py,pz,fx,fy,fz,tx,ty,tz,volts"
             <<",l_react,m_react,n_react";
    for(const auto name:{"motor","alpha_cmd","beta_cmd","alpha","beta","bend_mm","twist_deg","T","axial","alpha_eff","z_in"})
        for(int i=1;i<=4;i++) std::cout<<","<<name<<i;
    std::cout<<",east_sp,ve,req_e,miss_e,miss_d,miss_torque,roll_est,north_sp,xy_hold\n";
    // A trim applied in the estimator only changes the controller's body frame.
    const Quatf trim(Eulerf(math::radians(option("ROLL_TRIM",0)),0,0));
    const float move=option("MOVE_E",0);
    float east_sp=0, north_sp=0;
    bool xy_hold=true;
    // Optional sampled setpoints (s, N, E, vN, vE, aN, aE). A value of
    // 100000 encodes an unset PX4 field. Hold each sample until the next.
    std::vector<std::array<float,7>> records;
    size_t sample=0;
    if(const char *path=std::getenv("XY_TRACK")) {
        std::ifstream script(path);
        std::array<float,7> row{};
        while(script>>row[0]) {
            if(!(script>>row[1]>>row[2]>>row[3]>>row[4]>>row[5]>>row[6])) return 13;
            if(!records.empty() && row[0]<=records.back()[0]) return 13;
            records.push_back(row);
        }
        if(!script.eof() || records.empty() || records.front()[0]>0) return 13;
    }
    const float maxDistance=option("STOP_DISTANCE",15);
    const int count=std::lround(option("DURATION",25)*400);
    for(int k=0;k<count;k++){
        const double t=k/400.;
        const Vector3f vel=Vector3f(read("velocities/v-north-fps"),read("velocities/v-east-fps"),read("velocities/v-down-fps"))*.3048f;
        p+=vel*dt;
        const Eulerf e(read("attitude/phi-rad"),read("attitude/theta-rad"),read("attitude/psi-rad"));
        const Quatf q=Quatf(e)*trim.inversed();
        const Dcmf inv=Dcmf(q).transpose();
        const Vector3f raw=Dcmf(trim)*Vector3f(read("velocities/p-rad_sec"),read("velocities/q-rad_sec"),read("velocities/r-rad_sec"));
        if(!p.isAllFinite() || !raw.isAllFinite() || !q.isAllFinite()) return 8;
        for(int i=0;i<3;i++) {
            float val=lp[i].apply(hil?raw(i):n1[i].apply(n0[i].apply(raw(i))));
            dRate(i)+=dAlpha*((val-bodyRate(i))/dt-dRate(i));
            bodyRate(i)=val;
        }
        if(k%8==0) {
            r=target(t,track);
            omegaFF=Vector3f(r.rate,0,0);
            accelFF=Vector3f(r.accel,0,0);
            acc+=((vel-vOld)/.02f-acc)*vAlpha;
            vOld=vel;
            pos.setState({p,vel,acc,e(2)});
            auto goal=VectorPosition::empty_trajectory_setpoint;
            east_sp=(t>=20 && t<30)?move:0;
            Vector3f(0,east_sp,0).copyTo(goal.position);
            if(!records.empty() && t>=14) {
                while(sample+1<records.size() && records[sample+1][0]<=t-14) ++sample;
                const auto &v=records[sample];
                for(int axis=0;axis<2;axis++) {
                    goal.position[axis]=v[axis+1]==100000.f?NAN:v[axis+1];
                    goal.velocity[axis]=v[axis+3]==100000.f?NAN:v[axis+3];
                    goal.acceleration[axis]=v[axis+5]==100000.f?NAN:v[axis+5];
                }
                xy_hold=std::isfinite(goal.position[0]) && std::isfinite(goal.position[1]);
                north_sp=xy_hold?goal.position[0]:0;
                east_sp=xy_hold?goal.position[1]:0;
            }
            goal.yaw=0;
            pos.setInputSetpoint(goal);
            pos.setAllocationShortfall(shortfall);
            if(!pos.update(.02f)) return 9;
            vehicle_local_position_setpoint_s sp{};
            pos.getLocalPositionSetpoint(sp);
            force=Vector3f(sp.thrust);
            att.setAttitudeSetpoint(Quatf(Eulerf(r.bank,0,0)),0);
            att.setAngularReference(omegaFF,true);
        }
        if(k%2==0) rateSP=att.update(q);
        const Vector3f angFF=inv*accelFF-bodyRate.cross(inv*omegaFF);
        const auto torque=rate.update(bodyRate,rateSP,dRate,dt,false,angFF,scale);
        const Vector3f cmd=inv*force;
        Vector<float,6> req{};
        for(int i=0;i<3;i++){req(i)=torque(i);req(3+i)=cmd(i);}
        allocation.setFlightLimits(false,false,1,true,false,inv*Vector3f(0,0,-1));
        allocation.updateSetpoint(req,0,output,minimum,maximum);
        allocation.redistributeVectorThrust(dt,output,minimum,maximum);
        allocation.updateSetpointAfterSlew(dt,0,output,true);
        control_allocator_status_s status{};
        allocation.getUnallocatedControl(0,status);
        shortfall=Dcmf(q)*Vector3f(status.unallocated_thrust);
        for(int i=0;i<3;i++) {
            rate.setPositiveSaturationFlag(i,status.unallocated_torque[i]>FLT_EPSILON);
            rate.setNegativeSaturationFlag(i,status.unallocated_torque[i]<-FLT_EPSILON);
        }
        for(int i=0;i<12;i++) if(i<4 || k%servoPeriod==0)
            set("fcs/hil-control["+std::to_string(i)+"]",output(i));
        auto log=[&](double value){std::cout<<","<<value;};
        std::cout<<t;
        log(r.bank*deg);log(e(0)*deg);log(e(1)*deg);log(wrap_pi(e(2))*deg);log(raw(0)*deg);
        for(auto v:{bodyRate,rateSP}) for(int i=0;i<3;i++) log(v(i)*deg);
        log((bodyRate(0)-rateSP(0))*deg);
        for(auto v:{p,cmd,torque}) for(int i=0;i<3;i++) log(v(i));
        log(read("propulsion/battery/voltage-v"));
        for(auto a:{"l","m","n"})log(orig?0:read("fcs/cframe/"+std::string(a)+"-nm"));
        for(int n=0;n<3;n++) for(int i=0;i<4;i++)log(n==0?output(i):160*output(4+2*i+n-1));
        for(auto axis:{"outer","inner"}) for(int i=0;i<4;i++)log(deg*read("fcs/gimbal-"+std::string(axis)+"-rad["+std::to_string(i)+"]"));
        for(auto key:{"bend-m","twist-rad","pair-n","axial-n","actual-alpha-rad"}) for(int i=0;i<4;i++) {
            float factor=std::string(key)=="bend-m"?1000:std::string(key)=="pair-n" || std::string(key)=="axial-n"?1:deg;
            log(orig?0:factor*read("fcs/cframe/"+std::string(key)+"["+std::to_string(i)+"]"));
        }
        for(int i=0;i<4;i++)log(read("propulsion/engine["+std::to_string(i*2)+"]/z-position"));
        log(east_sp);log(vel(1));log(force(1));log(shortfall(1));log(shortfall(2));
        log(Vector3f(status.unallocated_torque).norm());log(Eulerf(q)(0)*deg);
        log(north_sp);log(xy_hold);
        std::cout<<"\n";
        if (p.norm()>maxDistance || raw.norm()>10.f || std::abs(wrap_pi(e(0)-r.bank))>math::radians(40.f)) break;
        for(int j=0;j<steps;j++) if(!js.Run()) return 10;
        if(!orig) for(auto key:{"l","m","n"}) {
            const float a=read("moments/"+std::string(key)+"-external-lbsft")*1.355817948f;
            const float b=read("fcs/cframe/"+std::string(key)+"-nm");
            if(!std::isfinite(a) || std::abs(a-b)>.0001f*(1+std::abs(a))) return 11;
        }
    }
}
