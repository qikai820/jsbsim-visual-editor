use crate::expression_xml::{get_attr, parse_f64, parse_xml_tree, XmlElement};
use std::borrow::Cow;

fn active_children<'a>(
    element: &'a XmlElement,
    tag: &'a str,
) -> impl Iterator<Item = &'a XmlElement> {
    element
        .children
        .iter()
        .filter(move |child| child.tag == tag && !child.disabled)
}

fn configured_section<'a>(
    root: &'a XmlElement,
    tag: &'a str,
    model: &str,
    main_path: &str,
    read: &mut impl FnMut(&str) -> Result<String, String>,
) -> Result<Option<Cow<'a, XmlElement>>, ()> {
    let Some(section) = active_children(root, tag).next() else {
        return Ok(None);
    };
    let Some(name) = get_attr(section, "file") else {
        return Ok(Some(Cow::Borrowed(section)));
    };
    for path in crate::remote_model::section_candidates(model, main_path, name).map_err(|_| ())? {
        if let Ok(xml) = read(&path) {
            let mut section_file = parse_xml_tree(&xml).map_err(|_| ())?;
            if section_file.tag != tag {
                return Err(());
            }
            section_file
                .children
                .extend(section.children.iter().cloned());
            return Ok(Some(Cow::Owned(section_file)));
        }
    }
    Err(())
}

fn number(element: &XmlElement, tag: &str) -> Option<f64> {
    active_children(element, tag)
        .next()
        .and_then(|child| parse_f64(&child.text))
}

fn has_token(text: &str, names: &[&str]) -> bool {
    text.to_ascii_lowercase()
        .split(|character: char| !character.is_ascii_alphanumeric())
        .any(|word| names.contains(&word))
}

/// Inspect only the sections needed by the model library. Loading every
/// referenced system here would contend with telemetry and full model reads.
pub fn classify(
    model: &str,
    main_path: &str,
    xml: &str,
    mut read: impl FnMut(&str) -> Result<String, String>,
) -> Option<&'static str> {
    let root = parse_xml_tree(xml).ok()?;
    if !matches!(root.tag.as_str(), "fdm_config" | "fdm_configuration") {
        return None;
    }
    let description = active_children(&root, "fileheader")
        .next()
        .and_then(|header| active_children(header, "description").next())
        .map_or("", |description| description.text.as_str());
    let propulsion = configured_section(&root, "propulsion", model, main_path, &mut read).ok()?;
    let engines: Vec<_> = propulsion
        .iter()
        .flat_map(|section| active_children(section, "engine"))
        .collect();
    let thrusters: Vec<_> = engines
        .iter()
        .flat_map(|engine| active_children(engine, "thruster"))
        .collect();
    let has_thruster_kind = |kind| {
        propulsion
            .iter()
            .flat_map(|section| active_children(section, kind))
            .next()
            .is_some()
            || thrusters.iter().any(|thruster| {
                active_children(thruster, kind).next().is_some()
                    || get_attr(thruster, "file").is_some_and(|file| {
                        has_token(file.rsplit('/').next().unwrap_or(file), &[kind])
                    })
            })
    };
    if has_thruster_kind("rotor") || has_token(description, &["helicopter"]) {
        return Some("helicopter");
    }
    if has_thruster_kind("nozzle")
        || propulsion
            .iter()
            .any(|section| active_children(section, "rocket_engine").next().is_some())
        || engines
            .iter()
            .any(|engine| active_children(engine, "rocket_engine").next().is_some())
    {
        return Some("rocket");
    }

    let lift_thrusters = thrusters
        .iter()
        .filter(|thruster| {
            let Some(orientation) = active_children(thruster, "orient").next() else {
                return false;
            };
            let pitch = number(orientation, "pitch").unwrap_or(0.0);
            let radians = if get_attr(orientation, "unit")
                .is_some_and(|unit| unit.eq_ignore_ascii_case("DEG"))
            {
                pitch.to_radians()
            } else {
                pitch
            };
            radians.sin() > 0.7
        })
        .count();
    if lift_thrusters >= 3 {
        return Some("multirotor");
    }

    // Some rotor models implement their thrust as external body forces.
    let reactions =
        configured_section(&root, "external_reactions", model, main_path, &mut read).ok()?;
    let lift_forces = reactions
        .iter()
        .flat_map(|section| active_children(section, "force"))
        .filter(|force| {
            get_attr(force, "frame") == Some("BODY")
                && active_children(force, "function").next().is_some()
                && active_children(force, "direction")
                    .next()
                    .is_some_and(|direction| {
                        let x = number(direction, "x").unwrap_or(0.0);
                        let y = number(direction, "y").unwrap_or(0.0);
                        let z = number(direction, "z").unwrap_or(0.0);
                        // The force function may supply the sign of the magnitude.
                        z.abs() > x.hypot(y)
                    })
        })
        .count();
    if lift_thrusters + lift_forces >= 3
        || has_token(
            description,
            &[
                "multirotor",
                "multicopter",
                "quadrotor",
                "quadcopter",
                "hexacopter",
                "octocopter",
                "tricopter",
            ],
        )
    {
        return Some("multirotor");
    }
    if lift_thrusters + lift_forces > 0 || active_children(&root, "buoyant_forces").next().is_some()
    {
        return None;
    }
    let metrics = configured_section(&root, "metrics", model, main_path, &mut read).ok()??;
    let has_wing_dimensions = number(&metrics, "wingarea").is_some_and(|area| area > 0.0)
        && number(&metrics, "wingspan").is_some_and(|span| span > 0.0);
    if !has_wing_dimensions {
        return None;
    }
    if engines.is_empty() {
        // Test bodies can define reference dimensions without flight surfaces.
        let control = active_children(&root, "flight_control").next()?;
        let has_controls = get_attr(control, "file").is_some()
            || active_children(control, "channel").next().is_some();
        let aerodynamics =
            configured_section(&root, "aerodynamics", model, main_path, &mut read).ok()??;
        let has_lift = active_children(&aerodynamics, "axis")
            .any(|axis| matches!(get_attr(axis, "name"), Some("LIFT" | "NORMAL")));
        if !has_controls || !has_lift {
            return None;
        }
    }
    Some("fixed_wing")
}

#[cfg(test)]
mod tests {
    use super::classify;

    #[test]
    fn distinguishes_lift_propellers_from_wing_reference_area() {
        let wing_metrics = "<metrics><wingarea>0.016</wingarea><wingspan>0.45</wingspan></metrics>";
        let inline_layout = format!(
            r#"<fdm_config>{wing_metrics}<propulsion file="Propulsion.xml"/></fdm_config>"#
        );
        let engine = r#"<engine file="motor"><thruster file="prop"><orient unit="DEG"><pitch>90</pitch></orient></thruster></engine>"#;
        let propulsion = format!("<propulsion>{}</propulsion>", engine.repeat(4));
        let path = "aircraft/sample/sample.xml";
        assert_eq!(
            classify("sample", path, &inline_layout, |path| {
                assert_eq!(path, "aircraft/sample/Propulsion.xml");
                Ok(propulsion.clone())
            }),
            Some("multirotor")
        );

        let inline_layout = format!(
            r#"<fdm_config>{wing_metrics}<propulsion><engine file="piston"><thruster file="prop"/></engine><!-- {} --></propulsion></fdm_config>"#,
            engine.repeat(4)
        );
        assert_eq!(
            classify("sample", path, &inline_layout, |_| unreachable!()),
            Some("fixed_wing")
        );
    }

    #[test]
    fn unreadable_propulsion_keeps_type_unknown() {
        let xml = r#"<fdm_config>
            <metrics><wingarea>10</wingarea><wingspan>5</wingspan></metrics>
            <propulsion file="missing.xml"/>
        </fdm_config>"#;
        assert_eq!(
            classify("sample", "aircraft/sample/sample.xml", xml, |_| Err(
                "missing".into()
            )),
            None
        );
    }
}
