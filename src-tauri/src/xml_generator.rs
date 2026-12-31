//! JSBSim XML generator — converts JSON graph data to JSBSim XML strings.
//!
//! XML generator and expression serializer for the desktop editor.

use serde_json::Value;

pub(crate) const MID360_IMU_PROPERTIES: [&str; 6] = [
    "imu_gyro_x_property", "imu_gyro_y_property", "imu_gyro_z_property",
    "imu_accel_x_property", "imu_accel_y_property", "imu_accel_z_property",
];

fn maybe_disabled(xml: String, data: &Value, level: usize) -> String {
    if data.get("disabled").and_then(Value::as_bool) == Some(true) {
        format!("{}{}", indent(level), crate::disabled_xml::comment_out_xml(xml.trim_start()))
    } else { xml }
}

// ── XML helper functions ────────────────────────────────────────────────────

fn indent(level: usize) -> String {
    "    ".repeat(level)
}

fn escape_xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// Build an XML element string at the given indentation level.
///
/// - `attrs`: ordered list of (key, value) attribute pairs
/// - `content`: `None` → self-closing tag; `Some(text)` without newlines →
///   inline element; `Some(block)` with newlines → block element with the
///   closing tag on its own line.
fn xml_element(name: &str, attrs: &[(&str, &str)], content: Option<&str>, level: usize) -> String {
    let ind = indent(level);
    let mut attr_str = String::new();
    for (k, v) in attrs {
        attr_str.push_str(&format!(" {}=\"{}\"", k, escape_xml(v)));
    }
    match content {
        None | Some("") => format!("{}<{}{}/>", ind, name, attr_str),
        Some(text) if !text.contains('\n') => {
            format!("{}<{}{}>{}</{}>", ind, name, attr_str, escape_xml(text), name)
        }
        Some(text) => {
            let content_str = if text.ends_with('\n') {
                text.to_string()
            } else {
                format!("{}\n", text)
            };
            format!("{}<{}{}>\n{}{}</{}>", ind, name, attr_str, content_str, ind, name)
        }
    }
}

/// Build an XML element whose content is **already serialized markup**.
///
/// `xml_element` escapes single-line content, which silently turns nested
/// markup such as `<output>sensor/imu/accelX</output>` into escaped text the
/// moment a component is left with exactly one child.  Every caller that
/// assembles children from other builders therefore has to use this variant
/// so the nested elements survive.
fn xml_element_raw(
    name: &str,
    attrs: &[(&str, &str)],
    content: Option<&str>,
    level: usize,
) -> String {
    let ind = indent(level);
    let mut attr_str = String::new();
    for (k, v) in attrs {
        attr_str.push_str(&format!(" {}=\"{}\"", k, escape_xml(v)));
    }
    match content {
        None | Some("") => format!("{}<{}{}/>", ind, name, attr_str),
        Some(text) if !text.contains('\n') => {
            format!("{}<{}{}>{}</{}>", ind, name, attr_str, text, name)
        }
        Some(text) => {
            let content_str = if text.ends_with('\n') {
                text.to_string()
            } else {
                format!("{}\n", text)
            };
            format!("{}<{}{}>\n{}{}</{}>", ind, name, attr_str, content_str, ind, name)
        }
    }
}

fn xml_simple(name: &str, value: &str, unit: Option<&str>, level: usize) -> String {
    if value.is_empty() {
        return String::new();
    }
    let attrs: Vec<(&str, &str)> = match unit {
        Some(u) if !u.is_empty() => vec![("unit", u)],
        _ => vec![],
    };
    xml_element(name, &attrs, Some(value), level)
}

fn xml_location(
    x: Option<f64>,
    y: Option<f64>,
    z: Option<f64>,
    unit: Option<&str>,
    tag: &str,
    level: usize,
) -> String {
    let ind = indent(level);
    let unit_attr = match unit {
        Some(u) if !u.is_empty() => format!(" unit=\"{}\"", u),
        _ => String::new(),
    };
    let xv = x.unwrap_or(0.0);
    let yv = y.unwrap_or(0.0);
    let zv = z.unwrap_or(0.0);
    let i1 = indent(level + 1);
    format!(
        "{}<{}{}>\n{}<x>{}</x>\n{}<y>{}</y>\n{}<z>{}</z>\n{}</{}>",
        ind, tag, unit_attr, i1, fmt_num(xv), i1, fmt_num(yv), i1, fmt_num(zv), ind, tag
    )
}

/// Format a number: drop trailing zeros for floats, keep integers clean.
fn fmt_num(v: f64) -> String {
    if v == v.floor() && v.abs() < 1e15 {
        format!("{}", v as i64)
    } else {
        format!("{}", v)
    }
}

/// Convert a serde_json::Value to a display string.
fn val_to_str(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Null => String::new(),
        _ => v.to_string(),
    }
}

fn component_property_xml(name: &str, field: &Value, level: usize) -> String {
    let attrs:Vec<(&str,&str)>=field.get("attrs").and_then(Value::as_object)
        .map(|object|object.iter().filter_map(|(key,value)|value.as_str().map(|text|(key.as_str(),text))).collect()).unwrap_or_default();
    let text=field.get("value").map(val_to_str).unwrap_or_default();
    if let Some(children)=field.get("children").and_then(Value::as_array) {
        let mut body=Vec::new();
        if !text.is_empty() {body.push(format!("{}{}",indent(level+1),escape_xml(&text)));}
        body.extend(children.iter().filter_map(|child|child.get("name").and_then(Value::as_str).map(|name|component_property_xml(name,child,level+1))));
        xml_element_raw(name,&attrs,Some(&body.join("\n")),level)
    } else {xml_element(name,&attrs,Some(&text),level)}
}

// ── Helpers for accessing node params ───────────────────────────────────────

fn get_params(node: &Value) -> &Value {
    node.get("data")
        .and_then(|d| d.get("params"))
        .unwrap_or(&Value::Null)
}

fn get_val(p: &Value) -> Option<String> {
    match p {
        Value::Null | Value::Object(_) if p.is_null() => None,
        Value::Object(_) => {
            if let Some(v) = p.get("value") {
                if v.is_null() {
                    None
                } else {
                    Some(val_to_str(v))
                }
            } else {
                None
            }
        }
        _ => {
            let s = val_to_str(p);
            if s.is_empty() { None } else { Some(s) }
        }
    }
}

fn get_unit(p: &Value) -> Option<String> {
    p.as_object()
        .and_then(|o| o.get("unit"))
        .and_then(|u| u.as_str())
        .map(|s| s.to_string())
}

fn get_val_or(p: &Value, default: &str) -> String {
    get_val(p).unwrap_or_else(|| default.to_string())
}

fn get_unit_or(p: &Value, default: &str) -> String {
    get_unit(p).unwrap_or_else(|| default.to_string())
}

// ── Expression tree → XML ───────────────────────────────────────────────────

fn expr_to_xml(expr: &Value, level: usize) -> String {
    if expr.is_null() || !expr.is_object() || expr.get("kind").is_none() {
        return format!("{}<value>0</value>", indent(level));
    }

    let kind = expr["kind"].as_str().unwrap_or("");
    let ind = indent(level);

    match kind {
        "value" => {
            let v = expr.get("value").map(|v| val_to_str(v)).unwrap_or_else(|| "0".into());
            format!("{}<value>{}</value>", ind, v)
        }
        "property" | "function_ref" => {
            let name = expr.get("name").map(|v| val_to_str(v)).unwrap_or_default();
            format!("{}<property>{}</property>", ind, escape_xml(&name))
        }
        "table" => table_to_xml(expr, level),
        "product" | "sum" | "min" | "max" | "avg" | "and" | "or" | "roundmultiple" => {
            let children = expr.get("children").and_then(|c| c.as_array());
            multi_arg_to_xml(kind, children, level)
        }
        "difference" | "quotient" | "mod" => {
            let null_val = Value::Null;
            let left = expr.get("left").unwrap_or(&null_val);
            let right = expr.get("right").unwrap_or(&null_val);
            two_arg_to_xml(kind, left, right, level)
        }
        "pow" => {
            let null_val = Value::Null;
            let base = expr.get("base").unwrap_or(&null_val);
            let exp = expr.get("exponent").unwrap_or(&null_val);
            two_arg_to_xml("pow", base, exp, level)
        }
        "atan2" => {
            let null_val = Value::Null;
            let y = expr.get("y").unwrap_or(&null_val);
            let x = expr.get("x").unwrap_or(&null_val);
            two_arg_to_xml("atan2", y, x, level)
        }
        "gt" | "lt" | "ge" | "le" | "eq" | "nq" => {
            let null_val = Value::Null;
            let left = expr.get("left").unwrap_or(&null_val);
            let right = expr.get("right").unwrap_or(&null_val);
            two_arg_to_xml(kind, left, right, level)
        }
        "abs" | "sin" | "cos" | "tan" | "asin" | "acos" | "atan" | "sqrt" | "exp"
        | "fraction" | "integer" | "toradians" | "todegrees" | "not" => {
            let null_val = Value::Null;
            let child = expr.get("child").unwrap_or(&null_val);
            unary_to_xml(kind, child, level)
        }
        "pi" => format!("{}<pi/>", ind),
        "random" => format!("{}<random/>", ind),
        "urandom" => format!("{}<urandom/>", ind),
        "ifthen" => {
            let null_val = Value::Null;
            let cond = expr.get("cond").unwrap_or(&null_val);
            let then = expr.get("then").unwrap_or(&null_val);
            let else_ = expr.get("else").unwrap_or(&null_val);
            format!(
                "{}<ifthen>\n{}\n{}\n{}\n{}</ifthen>",
                ind,
                expr_to_xml(cond, level + 1),
                expr_to_xml(then, level + 1),
                expr_to_xml(else_, level + 1),
                ind
            )
        }
        "switch" => {
            let mut parts = vec![];
            if let Some(idx) = expr.get("index") {
                parts.push(expr_to_xml(idx, level + 1));
            }
            if let Some(cases) = expr.get("cases").and_then(|c| c.as_array()) {
                for c in cases {
                    parts.push(expr_to_xml(c, level + 1));
                }
            }
            if let Some(def) = expr.get("default") {
                parts.push(expr_to_xml(def, level + 1));
            }
            format!("{}<switch>\n{}\n{}</switch>", ind, parts.join("\n"), ind)
        }
        _ => format!("{}<value>0</value>", ind),
    }
}

fn multi_arg_to_xml(tag: &str, children: Option<&Vec<Value>>, level: usize) -> String {
    let ind = indent(level);
    match children {
        None => format!("{}<{}{}/>", ind, tag, ""),
        Some(kids) if kids.is_empty() => format!("{}<{}{}/>", ind, tag, ""),
        Some(kids) => {
            let child_xml: Vec<String> = kids.iter().map(|c| expr_to_xml(c, level + 1)).collect();
            format!("{}<{}>\n{}\n{}</{}>", ind, tag, child_xml.join("\n"), ind, tag)
        }
    }
}

fn two_arg_to_xml(tag: &str, left: &Value, right: &Value, level: usize) -> String {
    let ind = indent(level);
    let left_xml = expr_to_xml(left, level + 1);
    let right_xml = expr_to_xml(right, level + 1);
    format!("{}<{}>\n{}\n{}\n{}</{}>", ind, tag, left_xml, right_xml, ind, tag)
}

fn unary_to_xml(tag: &str, child: &Value, level: usize) -> String {
    let ind = indent(level);
    let child_xml = expr_to_xml(child, level + 1);
    format!("{}<{}>\n{}\n{}</{}>", ind, tag, child_xml, ind, tag)
}

fn table_to_xml(expr: &Value, level: usize) -> String {
    let ind = indent(level);
    let table_type = expr.get("tableType").and_then(|v| v.as_str()).unwrap_or("1D");
    let var1 = expr.get("var1").and_then(|v| v.as_str()).unwrap_or("aero/alpha-rad");
    let var2 = expr.get("var2").and_then(|v| v.as_str()).unwrap_or("");

    match table_type {
        "2D" => {
            let var2_disp = if var2.is_empty() { "fcs/elevator-pos-rad" } else { var2 };
            let mut lines = vec![];
            lines.push(format!("{}<table>", ind));
            lines.push(format!(
                "{}<independentVar lookup=\"row\">{}</independentVar>",
                indent(level + 1),
                escape_xml(var1)
            ));
            lines.push(format!(
                "{}<independentVar lookup=\"column\">{}</independentVar>",
                indent(level + 1),
                escape_xml(var2_disp)
            ));
            lines.push(table_data_2d_to_xml(expr, level + 1));
            lines.push(format!("{}</table>", ind));
            lines.join("\n")
        }
        "3D" => {
            let var2_disp = if var2.is_empty() { "fcs/elevator-pos-rad" } else { var2 };
            let mut lines = vec![];
            lines.push(format!("{}<table>", ind));
            lines.push(format!(
                "{}<independentVar lookup=\"row\">{}</independentVar>",
                indent(level + 1),
                escape_xml(var1)
            ));
            lines.push(format!(
                "{}<independentVar lookup=\"column\">{}</independentVar>",
                indent(level + 1),
                escape_xml(var2_disp)
            ));
            lines.push(format!(
                "{}<independentVar lookup=\"table\">{}</independentVar>",
                indent(level + 1),
                escape_xml(expr.get("var3").and_then(|v| v.as_str()).unwrap_or(""))
            ));
            lines.push(table_data_3d_to_xml(expr, level + 1));
            lines.push(format!("{}</table>", ind));
            lines.join("\n")
        }
        _ => {
            // 1D
            let mut lines = vec![];
            lines.push(format!("{}<table>", ind));
            lines.push(format!(
                "{}<independentVar>{}</independentVar>",
                indent(level + 1),
                escape_xml(var1)
            ));
            lines.push(table_data_1d_to_xml(expr, level + 1));
            lines.push(format!("{}</table>", ind));
            lines.join("\n")
        }
    }
}

fn table_data_1d_to_xml(expr: &Value, level: usize) -> String {
    let ind = indent(level);
    let bp = expr
        .get("breakpoints1")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let data = expr
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut lines = vec![format!("{}<tableData>", ind)];
    for i in 0..data.len() {
        let b = if i < bp.len() {
            val_to_str(&bp[i])
        } else {
            "0".into()
        };
        let v = if let Some(row) = data[i].as_array() {
            if !row.is_empty() {
                val_to_str(&row[0])
            } else {
                "0".into()
            }
        } else {
            val_to_str(&data[i])
        };
        lines.push(format!("{}    {}\t{}", ind, b, v));
    }
    lines.push(format!("{}</tableData>", ind));
    lines.join("\n")
}

fn table_data_2d_to_xml(expr: &Value, level: usize) -> String {
    let ind = indent(level);
    let bp1 = expr
        .get("breakpoints1")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let bp2 = expr
        .get("breakpoints2")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let data = expr
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut lines = vec![format!("{}<tableData>", ind)];

    // Header row
    let mut header = vec![String::new()];
    for b in &bp2 {
        header.push(val_to_str(b));
    }
    lines.push(format!("{}    {}", ind, header.join("\t")));

    // Data rows
    for r in 0..data.len() {
        let mut row = vec![if r < bp1.len() {
            val_to_str(&bp1[r])
        } else {
            "0".into()
        }];
        let row_data = data[r].as_array();
        for c in 0..bp2.len() {
            let v = row_data
                .and_then(|rd| rd.get(c))
                .map(|v| val_to_str(v))
                .unwrap_or_else(|| "0".into());
            row.push(v);
        }
        lines.push(format!("{}    {}", ind, row.join("\t")));
    }
    lines.push(format!("{}</tableData>", ind));
    lines.join("\n")
}

fn table_data_3d_to_xml(expr: &Value, level: usize) -> String {
    let ind = indent(level);
    let bp1 = expr
        .get("breakpoints1")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let bp2 = expr
        .get("breakpoints2")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let bp3 = expr
        .get("breakpoints3")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let data = expr
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let rows_per_table = if bp1.is_empty() { 1 } else { bp1.len() };
    let cols = if bp2.is_empty() { 1 } else { bp2.len() };

    let mut lines = vec![];
    for t in 0..bp3.len() {
        lines.push(format!(
            "{}<tableData breakPoint=\"{}\">",
            ind,
            val_to_str(&bp3[t])
        ));

        // Header
        let mut header = vec![String::new()];
        for b in &bp2 {
            header.push(val_to_str(b));
        }
        lines.push(format!("{}    {}", ind, header.join("\t")));

        let start_row = t * rows_per_table;
        for r in 0..rows_per_table {
            let idx = start_row + r;
            let mut row = vec![if r < bp1.len() {
                val_to_str(&bp1[r])
            } else {
                "0".into()
            }];
            for c in 0..cols {
                let v = data
                    .get(idx)
                    .and_then(|d| d.as_array())
                    .and_then(|rd| rd.get(c))
                    .map(|v| val_to_str(v))
                    .unwrap_or_else(|| "0".into());
                row.push(v);
            }
            lines.push(format!("{}    {}", ind, row.join("\t")));
        }
        lines.push(format!("{}</tableData>", ind));
    }
    lines.join("\n")
}

// ── Channel / component serialization ───────────────────────────────────────

fn serialize_channel_item(it: &Value, level: usize) -> Option<String> {
    if it.get("disabled").and_then(Value::as_bool) == Some(true) {
        let mut enabled = it.clone();
        enabled.as_object_mut()?.remove("disabled");
        return serialize_channel_item(&enabled, level).map(|xml| maybe_disabled(xml, it, level));
    }
    if it.is_null() || !it.is_object() {
        return None;
    }
    let it_type = it.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if it_type.is_empty() {
        return None;
    }
    let name = it.get("name").and_then(|v| v.as_str()).unwrap_or("");
    let mut attrs: Vec<(&str, &str)> = if !name.is_empty() {
        vec![("name", name)]
    } else {
        vec![]
    };
    if let Some(kind) = it.get("functionType").and_then(Value::as_str) {
        attrs.push(("type", kind));
    }

    // The canvas presents a constant as a source block, but JSBSim has no
    // <constant> FCS component. Encode it as a valid constant fcs_function.
    if it_type == "constant" {
        let value = it.get("componentProps")
            .and_then(|props| props.get("constant"))
            .and_then(|constant| constant.get("value"))
            .map(val_to_str)
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "0".to_string());
        let body = xml_element("value", &[], Some(&value), level + 2);
        let function = xml_element_raw("function", &[], Some(&body), level + 1);
        return Some(xml_element_raw("fcs_function", &attrs, Some(&function), level));
    }

    // function / fcs_function with expression tree
    if (it_type == "function" || it_type == "fcs_function") && it.get("expression").is_some() {
        let body = expr_to_xml(&it["expression"], level + 1);
        let clip_min = it.get("cliptoMin").map(val_to_str).filter(|s| !s.trim().is_empty());
        let clip_max = it.get("cliptoMax").map(val_to_str).filter(|s| !s.trim().is_empty());
        let has_clip = clip_min.is_some() || clip_max.is_some();

        if it_type == "fcs_function" {
            let mut inner = vec![];
            if has_clip {
                let mut ci = vec![];
                if let Some(ref mn) = clip_min {
                    ci.push(xml_element("min", &[], Some(mn), level + 2));
                }
                if let Some(ref mx) = clip_max {
                    ci.push(xml_element("max", &[], Some(mx), level + 2));
                }
                inner.push(xml_element_raw("clipto", &[], Some(&ci.join("\n")), level + 1));
            }
            inner.push(xml_element_raw("function", &[], Some(&body), level + 1));
            if let Some(output) = it.get("output").and_then(|v| v.as_str()) {
                if !output.is_empty() {
                    inner.push(xml_element("output", &[], Some(output), level + 1));
                }
            }
            return Some(xml_element_raw("fcs_function", &attrs, Some(&inner.join("\n")), level));
        }

        // Bare <function>
        let func_content = if has_clip {
            let mut ci = vec![];
            if let Some(ref mn) = clip_min {
                ci.push(xml_element("min", &[], Some(mn), level + 2));
            }
            if let Some(ref mx) = clip_max {
                ci.push(xml_element("max", &[], Some(mx), level + 2));
            }
            let clip_xml = xml_element_raw("clipto", &[], Some(&ci.join("\n")), level + 1);
            format!("{}\n{}", body, clip_xml)
        } else {
            body
        };
        return Some(xml_element_raw("function", &attrs, Some(&func_content), level));
    }

    // Other components: emit componentProps as child elements
    let comp = it.get("componentProps").and_then(|v| v.as_object());
    let mut lines: Vec<String> = vec![];

    if let Some(comp) = comp {
        // Top-level <property> references
        if let Some(props_val) = comp.get("properties") {
            let arr: Vec<String> = if let Some(a) = props_val.as_array() {
                a.iter().map(|v| val_to_str(v)).collect()
            } else if let Some(inner) = props_val.get("value") {
                vec![val_to_str(inner)]
            } else {
                vec![]
            };
            for p in &arr {
                if !p.is_empty() {
                    lines.push(xml_element("property", &[], Some(p), level + 1));
                }
            }
        }

        // Clipping
        let clip_min = comp
            .get("clipto_min")
            .and_then(|v| v.get("value"))
            .map(val_to_str)
            .filter(|value| !value.trim().is_empty());
        let clip_max = comp
            .get("clipto_max")
            .and_then(|v| v.get("value"))
            .map(val_to_str)
            .filter(|value| !value.trim().is_empty());
        if clip_min.is_some() || clip_max.is_some() {
            let mut inner = vec![];
            if let Some(mn) = clip_min {
                inner.push(xml_element("min", &[], Some(&mn), level + 2));
            }
            if let Some(mx) = clip_max {
                inner.push(xml_element("max", &[], Some(&mx), level + 2));
            }
            lines.push(xml_element_raw("clipto", &[], Some(&inner.join("\n")), level + 1));
        }

        // Inputs
        if let Some(inputs) = comp.get("inputs").and_then(|v| v.as_array()) {
            let gains = comp.get("gains").and_then(|v| v.as_array());
            for (i, sig) in inputs.iter().enumerate() {
                let sig_str = val_to_str(sig);
                if !sig_str.trim().is_empty() {
                    lines.push(xml_element("input", &[], Some(&sig_str), level + 1));
                }
                if let Some(gains_arr) = gains {
                    if let Some(g) = gains_arr.get(i) {
                        let g_str = val_to_str(g);
                        if !g_str.trim().is_empty() {
                            lines.push(xml_element("gain", &[], Some(&g_str), level + 1));
                        }
                    }
                }
            }
        } else if let Some(input_val) = comp.get("input") {
            let input_str = input_val
                .get("value")
                .map(|v| val_to_str(v))
                .unwrap_or_default();
            if !input_str.is_empty() {
                let input_attrs: Vec<(&str, &str)> = input_val
                    .get("attrs")
                    .and_then(|a| a.as_object())
                    .map(|o| {
                        o.iter()
                            .filter_map(|(k, v)| v.as_str().map(|s| (k.as_str(), s)))
                            .collect()
                    })
                    .unwrap_or_default();
                lines.push(xml_element("input", &input_attrs, Some(&input_str), level + 1));

                if let Some(gain_val) = comp.get("gain") {
                    let gain_str = gain_val
                        .get("value")
                        .map(|v| val_to_str(v))
                        .unwrap_or_default();
                    if !gain_str.is_empty() {
                        let gain_attrs: Vec<(&str, &str)> = gain_val
                            .get("attrs")
                            .and_then(|a| a.as_object())
                            .map(|o| {
                                o.iter()
                                    .filter_map(|(k, v)| v.as_str().map(|s| (k.as_str(), s)))
                                    .collect()
                            })
                            .unwrap_or_default();
                        lines.push(xml_element("gain", &gain_attrs, Some(&gain_str), level + 1));
                    }
                }
            }
        } else if let Some(gain_val) = comp.get("gain") {
            let gain_str = gain_val.get("value").map(val_to_str).unwrap_or_default();
            if !gain_str.is_empty() {
                let gain_attrs: Vec<(&str, &str)> = gain_val.get("attrs").and_then(|a| a.as_object())
                    .map(|object| object.iter().filter_map(|(key, value)| value.as_str().map(|text| (key.as_str(), text))).collect())
                    .unwrap_or_default();
                lines.push(xml_element("gain", &gain_attrs, Some(&gain_str), level + 1));
            }
        }

        // Remaining scalar props
        let skip_keys = [
            "properties", "clipto_min", "clipto_max", "input", "gain", "inputs", "gains", "output",
        ];
        for (field, field_data) in comp {
            if skip_keys.contains(&field.as_str()) {
                continue;
            }
            let val = field_data
                .get("value")
                .map(|v| val_to_str(v))
                .unwrap_or_default();
            let attr_entries: Vec<(&str, &str)> = field_data
                .get("attrs")
                .and_then(|a| a.as_object())
                .map(|o| {
                    o.iter()
                        .filter_map(|(k, v)| v.as_str().map(|s| (k.as_str(), s)))
                        .collect()
                })
                .unwrap_or_default();
            if let Some(children) = field_data.get("children").and_then(|value| value.as_array()) {
                let _=children;
                lines.push(component_property_xml(field,field_data,level+1));
            } else {
                if val.is_empty() && attr_entries.is_empty() {
                    continue;
                }
                lines.push(xml_element(field, &attr_entries, Some(&val), level + 1));
            }
            if let Some(repeated)=field_data.get("repeated").and_then(Value::as_array) {
                lines.extend(repeated.iter().map(|entry|component_property_xml(field,entry,level+1)));
            }
        }

        // Output last
        if let Some(out_val) = comp.get("output").and_then(|v| v.get("value")) {
            let out_str = val_to_str(out_val);
            if !out_str.trim().is_empty() {
                lines.push(xml_element("output", &[], Some(&out_str), level + 1));
            }
        }
    }

    if lines.is_empty() {
        return None;
    }
    // `lines` holds serialized child elements, not text.
    Some(xml_element_raw(it_type, &attrs, Some(&lines.join("\n")), level))
}

fn serialize_channel_blocks(params: &Value) -> Vec<String> {
    let channels_str = params
        .get("channels")
        .and_then(|v| v.as_str())
        .unwrap_or("[]");
    let channels: Vec<Value> = serde_json::from_str(channels_str).unwrap_or_default();
    let mut blocks = vec![];
    for (channel_index, ch) in channels.iter().enumerate() {
        let ch_name = ch.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let items = ch
            .get("items")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter().enumerate()
                    .filter_map(|(item_index, it)| {
                        // Existing drafts could contain an unnamed constant
                        // created before the canvas supplied defaults.
                        if it.get("type").and_then(|value| value.as_str()) == Some("constant")
                            && it.get("name").and_then(|value| value.as_str()).unwrap_or("").is_empty() {
                            let mut named = it.clone();
                            named["name"] = Value::String(format!("fcs/canvas-constant-{}-{}", channel_index + 1, item_index + 1));
                            serialize_channel_item(&named, 3)
                        } else {
                            serialize_channel_item(it, 3)
                        }
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();

        if !ch_name.is_empty() || !items.is_empty() {
            let mut owned_attrs: Vec<(String, String)> = ch.get("attrs").and_then(|v| v.as_object())
                .map(|object| object.iter().map(|(key, value)| (key.clone(), val_to_str(value))).collect())
                .unwrap_or_default();
            if !ch_name.is_empty() {
                owned_attrs.insert(0, ("name".to_string(), ch_name.to_string()));
            }
            let ch_attrs: Vec<(&str, &str)> = owned_attrs.iter()
                .map(|(key, value)| (key.as_str(), value.as_str())).collect();
            let content = if items.is_empty() {
                None
            } else {
                Some(items.join("\n"))
            };
            // `items` are serialized component elements, not text.
            blocks.push(maybe_disabled(xml_element_raw("channel", &ch_attrs, content.as_deref(), 2), ch, 2));
        }
    }
    blocks
}

// A measurement function may convert the preceding channel's raw output
// for the next channel. Moving it to the top would cache the prior frame.
fn serialize_system_signals(params: &Value) -> Vec<String> {
    let channels = serialize_channel_blocks(params);
    let items: Vec<Value> = params.get("topLevelItems").and_then(|v| v.as_str())
        .and_then(|text| serde_json::from_str(text).ok()).unwrap_or_default();
    let mut groups = vec![Vec::new(); channels.len() + 1];
    for item in items {
        let index = item.get("afterChannels").and_then(Value::as_u64).unwrap_or(0) as usize;
        if let Some(xml) = serialize_channel_item(&item, 1) {
            groups[index.min(channels.len())].push(xml);
        }
    }
    for (group, channel) in groups.iter_mut().zip(channels) {
        group.push(channel);
    }
    groups.into_iter().flatten().collect()
}

fn serialize_system_properties(params: &Value, level: usize) -> Vec<String> {
    if let Some(definitions) = params.get("propertyDefinitions").and_then(|v| v.as_str())
        .and_then(|text| serde_json::from_str::<Vec<Value>>(text).ok()) {
        return definitions.iter().filter_map(|definition| {
            let name = definition.get("name")?.as_str()?;
            let attrs: Vec<(&str, &str)> = definition.get("attrs").and_then(|v| v.as_object())
                .map(|object| object.iter().filter_map(|(key, value)| value.as_str().map(|text| (key.as_str(), text))).collect())
                .unwrap_or_default();
            Some(xml_element("property", &attrs, Some(name), level))
        }).collect();
    }
    params.get("properties").and_then(|v| v.as_str()).map(|text| {
        text.split(',').map(str::trim).filter(|value| !value.is_empty())
            .map(|value| xml_element("property", &[], Some(value), level)).collect()
    }).unwrap_or_default()
}

// ── Node grouping ───────────────────────────────────────────────────────────

fn group_nodes_by_type(nodes: &[Value]) -> std::collections::HashMap<String, Vec<&Value>> {
    let mut groups: std::collections::HashMap<String, Vec<&Value>> =
        std::collections::HashMap::new();
    for node in nodes {
        let ntype = node
            .get("data")
            .and_then(|d| d.get("componentType"))
            .and_then(|v| v.as_str())
            .or_else(|| node.get("type").and_then(|v| v.as_str()))
            .unwrap_or("unknown");
        groups.entry(ntype.to_string()).or_default().push(node);
    }
    groups
}

// ── Section builders ────────────────────────────────────────────────────────

fn build_file_header(aircraft: &Value) -> String {
    let mut lines = vec![];
    let name = aircraft
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("Unnamed Aircraft");
    lines.push(xml_element("name", &[], Some(name), 1));
    /* Keep the file-header revision independent from the JSBSim schema
     * version.  Legacy models contain SVN values such as "$Revision: 1.91
     * $" here; copying those into fdm_config makes the next load invalid. */
    lines.push(xml_element("version", &[], Some("2.0"), 1));
    if let Some(rel) = aircraft.get("release").and_then(|v| v.as_str()) {
        let desc = format!("Aircraft configuration - {}", rel);
        lines.push(xml_element("description", &[], Some(&desc), 1));
    }
    xml_element_raw("fileheader", &[], Some(&lines.join("\n")), 0)
}

fn build_metrics(groups: &std::collections::HashMap<String, Vec<&Value>>) -> String {
    let mut lines = vec![];

    // Wing nodes
    if let Some(wing_nodes) = groups.get("wing") {
        for wing in wing_nodes {
            let p = get_params(wing);
            if p.get("wingarea").is_some() {
                lines.push(xml_simple(
                    "wingarea",
                    &get_val_or(p.get("wingarea").unwrap(), ""),
                    Some(&get_unit_or(p.get("wingarea").unwrap(), "FT2")),
                    1,
                ));
            }
            if p.get("wingspan").is_some() {
                lines.push(xml_simple(
                    "wingspan",
                    &get_val_or(p.get("wingspan").unwrap(), ""),
                    Some(&get_unit_or(p.get("wingspan").unwrap(), "FT")),
                    1,
                ));
            }
            if p.get("chord").is_some() {
                lines.push(xml_simple(
                    "chord",
                    &get_val_or(p.get("chord").unwrap(), ""),
                    Some(&get_unit_or(p.get("chord").unwrap(), "FT")),
                    1,
                ));
            }
            if p.get("wing_incidence").is_some() {
                lines.push(xml_simple(
                    "wing_incidence",
                    &get_val_or(p.get("wing_incidence").unwrap(), ""),
                    Some(&get_unit_or(p.get("wing_incidence").unwrap(), "DEG")),
                    1,
                ));
            }
            if let Some(loc) = p.get("location").and_then(|v| v.as_object()) {
                let x = loc.get("x").and_then(|v| v.as_f64());
                let y = loc.get("y").and_then(|v| v.as_f64());
                let z = loc.get("z").and_then(|v| v.as_f64());
                let unit = loc
                    .get("unit")
                    .and_then(|v| v.as_str())
                    .unwrap_or("IN");
                lines.push(xml_location(x, y, z, Some(unit), "location", 1));
            }
        }
    }

    // htail nodes
    if let Some(htail_nodes) = groups.get("htail") {
        for ht in htail_nodes {
            let p = get_params(ht);
            if p.get("area").is_some() {
                lines.push(xml_simple(
                    "htailarea",
                    &get_val_or(p.get("area").unwrap(), ""),
                    Some(&get_unit_or(p.get("area").unwrap(), "FT2")),
                    1,
                ));
            }
            if p.get("arm").is_some() {
                lines.push(xml_simple(
                    "htailarm",
                    &get_val_or(p.get("arm").unwrap(), ""),
                    Some(&get_unit_or(p.get("arm").unwrap(), "FT")),
                    1,
                ));
            }
            if p.get("htailarea").is_some() {
                lines.push(xml_simple(
                    "htailarea",
                    &get_val_or(p.get("htailarea").unwrap(), ""),
                    Some(&get_unit_or(p.get("htailarea").unwrap(), "FT2")),
                    1,
                ));
            }
            if p.get("htailarm").is_some() {
                lines.push(xml_simple(
                    "htailarm",
                    &get_val_or(p.get("htailarm").unwrap(), ""),
                    Some(&get_unit_or(p.get("htailarm").unwrap(), "FT")),
                    1,
                ));
            }
        }
    }

    // vtail nodes
    if let Some(vtail_nodes) = groups.get("vtail") {
        for vt in vtail_nodes {
            let p = get_params(vt);
            if p.get("area").is_some() {
                lines.push(xml_simple(
                    "vtailarea",
                    &get_val_or(p.get("area").unwrap(), ""),
                    Some(&get_unit_or(p.get("area").unwrap(), "FT2")),
                    1,
                ));
            }
            if p.get("arm").is_some() {
                lines.push(xml_simple(
                    "vtailarm",
                    &get_val_or(p.get("arm").unwrap(), ""),
                    Some(&get_unit_or(p.get("arm").unwrap(), "FT")),
                    1,
                ));
            }
            if p.get("vtailarea").is_some() {
                lines.push(xml_simple(
                    "vtailarea",
                    &get_val_or(p.get("vtailarea").unwrap(), ""),
                    Some(&get_unit_or(p.get("vtailarea").unwrap(), "FT2")),
                    1,
                ));
            }
            if p.get("vtailarm").is_some() {
                lines.push(xml_simple(
                    "vtailarm",
                    &get_val_or(p.get("vtailarm").unwrap(), ""),
                    Some(&get_unit_or(p.get("vtailarm").unwrap(), "FT")),
                    1,
                ));
            }
        }
    }

    let content = if lines.is_empty() {
        String::new()
    } else {
        lines.join("\n")
    };
    xml_element_raw("metrics", &[], Some(&content), 0)
}

fn build_mass_balance(groups: &std::collections::HashMap<String, Vec<&Value>>) -> String {
    let mut lines = vec![];

    // Fuselage → emptywt, cg
    if let Some(fus_nodes) = groups.get("fuselage") {
        for fus in fus_nodes {
            let p = get_params(fus);
            if let Some(ew) = p.get("emptywt") {
                let val = if ew.is_object() {
                    ew.get("value").map(|v| val_to_str(v)).unwrap_or_default()
                } else {
                    val_to_str(ew)
                };
                let unit = if ew.is_object() {
                    ew.get("unit").and_then(|v| v.as_str()).map(|s| s.to_string())
                } else {
                    None
                };
                if !val.is_empty() {
                    lines.push(xml_simple("emptywt", &val, unit.as_deref(), 1));
                }
            }
            if let Some(cg) = p.get("cg").and_then(|v| v.as_object()) {
                let x = cg.get("x").and_then(|v| v.as_f64());
                let y = cg.get("y").and_then(|v| v.as_f64());
                let z = cg.get("z").and_then(|v| v.as_f64());
                let unit = cg.get("unit").and_then(|v| v.as_str());
                let mut loc = xml_location(x, y, z, unit, "location", 1);
                // Insert name="CG" attribute
                loc = loc.replacen("<location", "<location name=\"CG\"", 1);
                lines.push(loc);
            }
        }
    }

    // Inertia node
    if let Some(inertia_nodes) = groups.get("inertia") {
        for iner in inertia_nodes {
            let p = get_params(iner);
            for (field, default_unit) in &[
                ("ixx", "SLUG*FT2"),
                ("iyy", "SLUG*FT2"),
                ("izz", "SLUG*FT2"),
                ("ixy", "SLUG*FT2"),
                ("ixz", "SLUG*FT2"),
                ("iyz", "SLUG*FT2"),
            ] {
                if let Some(v) = p.get(*field) {
                    lines.push(xml_simple(field, &get_val_or(v, ""), Some(&get_unit_or(v, default_unit)), 1));
                }
            }
        }
    }

    // Point masses
    if let Some(pm_nodes) = groups.get("point_mass") {
        for pm in pm_nodes {
            let p = get_params(pm);
            let mut pm_lines = vec![];
            if let Some(w) = p.get("weight") {
                pm_lines.push(xml_simple(
                    "weight",
                    &get_val_or(w, ""),
                    Some(&get_unit_or(w, "LBS")),
                    2,
                ));
            }
            if let Some(loc) = p.get("location").and_then(|v| v.as_object()) {
                let x = loc.get("x").and_then(|v| v.as_f64());
                let y = loc.get("y").and_then(|v| v.as_f64());
                let z = loc.get("z").and_then(|v| v.as_f64());
                let unit = loc.get("unit").and_then(|v| v.as_str()).unwrap_or("IN");
                pm_lines.push(xml_location(x, y, z, Some(unit), "location", 2));
            }
            let pm_attrs: Vec<(&str, &str)> = p
                .get("name")
                .and_then(|v| v.as_str())
                .map(|n| vec![("name", n)])
                .unwrap_or_default();
            lines.push(xml_element_raw(
                "pointmass",
                &pm_attrs,
                Some(&pm_lines.join("\n")),
                1,
            ));
        }
    }

    let content = if lines.is_empty() {
        String::new()
    } else {
        lines.join("\n")
    };
    xml_element_raw("mass_balance", &[], Some(&content), 0)
}

fn build_ground_reactions(groups: &std::collections::HashMap<String, Vec<&Value>>) -> String {
    let mut lines = vec![];

    if let Some(gear_nodes) = groups.get("landing_gear") {
        for gear in gear_nodes {
            let p = get_params(gear);
            let mut gear_lines = vec![];

            if let Some(loc) = p.get("location").and_then(|v| v.as_object()) {
                let x = loc.get("x").and_then(|v| v.as_f64());
                let y = loc.get("y").and_then(|v| v.as_f64());
                let z = loc.get("z").and_then(|v| v.as_f64());
                let unit = loc.get("unit").and_then(|v| v.as_str()).unwrap_or("IN");
                gear_lines.push(xml_location(x, y, z, Some(unit), "location", 2));
            }

            for field in &["static_friction", "dynamic_friction", "rolling_friction"] {
                if let Some(v) = p.get(*field) {
                    let s = val_to_str(v);
                    if !s.is_empty() {
                        let val = if v.is_object() {
                            v.get("value").map(|vv| val_to_str(vv)).unwrap_or(s)
                        } else {
                            s
                        };
                        if !val.is_empty() {
                            gear_lines.push(xml_element(field, &[], Some(&val), 2));
                        }
                    }
                }
            }

            if let Some(v) = p.get("spring_coeff") {
                gear_lines.push(xml_simple(
                    "spring_coeff",
                    &get_val_or(v, ""),
                    Some(&get_unit_or(v, "LBS/FT")),
                    2,
                ));
            }
            if let Some(v) = p.get("damping_coeff") {
                gear_lines.push(xml_simple(
                    "damping_coeff",
                    &get_val_or(v, ""),
                    Some(&get_unit_or(v, "LBS/FT/SEC")),
                    2,
                ));
            }
            if let Some(v) = p.get("max_steer") {
                gear_lines.push(xml_simple(
                    "max_steer",
                    &get_val_or(v, ""),
                    Some(&get_unit_or(v, "DEG")),
                    2,
                ));
            }
            if let Some(v) = p.get("brake_group").and_then(|v| v.as_str()) {
                if !v.is_empty() {
                    gear_lines.push(xml_element("brake_group", &[], Some(v), 2));
                }
            }
            if let Some(v) = p.get("retractable") {
                let s = val_to_str(v);
                if !s.is_empty() {
                    let val = if v.is_object() {
                        v.get("value").map(|vv| val_to_str(vv)).unwrap_or(s)
                    } else {
                        s
                    };
                    if !val.is_empty() {
                        gear_lines.push(xml_element("retractable", &[], Some(&val), 2));
                    }
                }
            }

            let mut contact_attrs = vec![];
            if let Some(n) = p.get("name").and_then(|v| v.as_str()) {
                if !n.is_empty() {
                    contact_attrs.push(("name", n));
                }
            }
            if let Some(t) = p.get("type").and_then(|v| v.as_str()) {
                if !t.is_empty() {
                    contact_attrs.push(("type", t));
                }
            }
            lines.push(xml_element_raw(
                "contact",
                &contact_attrs,
                Some(&gear_lines.join("\n")),
                1,
            ));
        }
    }

    let content = if lines.is_empty() {
        String::new()
    } else {
        lines.join("\n")
    };
    xml_element_raw("ground_reactions", &[], Some(&content), 0)
}

fn sensor_cpu(params: &Value, component: &str) -> Result<Option<String>, String> {
    let text = get_val_or(&params["cpu"], "");
    let text = text.trim();
    if text.is_empty() {
        return Ok(None);
    }
    if !text.bytes().all(|byte| byte.is_ascii_digit()) || text.parse::<i32>().is_err() {
        return Err(format!("{component} CPU 核号须为从 0 开始的整数，留空使用自动调度。"));
    }
    Ok(Some(text.to_owned()))
}

fn build_mid360(params: &Value) -> Result<String, String> {
    let ip = get_val_or(&params["ip"], "");
    let serial = get_val_or(&params["serial"], "JSBSIM-MID360");
    let disabled = params["disabled"].as_bool().unwrap_or(false);
    if !disabled {
        let address = ip.parse::<std::net::Ipv4Addr>()
            .map_err(|_| "MID-360 需要填写仿真机本地 IPv4。")?;
        if address.is_unspecified() || address.is_broadcast() || address.is_multicast() {
            return Err("MID-360 需要有效的本地单播 IPv4。".into());
        }
        if serial.is_empty() || serial.len() > 15 ||
            !serial.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
            return Err("MID-360 序列号须为 1～15 个英文字母、数字、连字符或下划线。".into());
        }
    }

    let mut numbers = Vec::new();
    for (key, default, min, max) in [
        ("point_rate", "20000", 20_000., 200_000.),
        ("range_m", "40", 1., 70.),
        ("imu_rate_hz", "200", 1., 1000.),
        ("x_m", "0", -100., 100.),
        ("y_m", "0", -100., 100.),
        ("z_m", "0", -100., 100.),
        ("roll_deg", "0", -180., 180.),
        ("pitch_deg", "0", -180., 180.),
        ("yaw_deg", "0", -180., 180.),
    ] {
        let text = get_val_or(&params[key], default);
        let value = text.parse::<f64>().map_err(|_| format!("MID-360 参数无效：{key}"))?;
        let integer = matches!(key, "point_rate" | "imu_rate_hz");
        if !value.is_finite() || value < min || value > max || (integer && value.fract() != 0.) {
            return Err(format!("MID-360 参数范围错误：{key}"));
        }
        numbers.push((key, text));
    }
    let mut attrs = vec![("version", "1"), ("ip", ip.as_str()), ("serial", serial.as_str())];
    let cpu = sensor_cpu(params, "MID-360")?;
    if let Some(cpu) = cpu.as_deref() {
        attrs.push(("cpu", cpu));
    }
    attrs.extend(numbers.iter().map(|(key, value)| (*key, value.as_str())));
    attrs.extend(MID360_IMU_PROPERTIES.into_iter().filter_map(|key| {
        let path = params[key].as_str()?.trim();
        (!path.is_empty()).then_some((key, path))
    }));
    Ok(maybe_disabled(xml_element("mid360", &attrs, None, 0), params, 0))
}

fn build_network_camera(params: &Value) -> Result<String, String> {
    let ip = get_val_or(&params["ip"], "0.0.0.0");
    let codec = get_val_or(&params["codec"], "mjpeg");
    if !matches!(codec.as_str(), "mjpeg" | "h264" | "h265") && !params["disabled"].as_bool().unwrap_or(false) {
        return Err(format!("摄像头编码格式无效：{codec}"));
    }
    if !params["disabled"].as_bool().unwrap_or(false) {
        let address = ip.parse::<std::net::Ipv4Addr>()
            .map_err(|_| "摄像头需要有效的监听 IPv4。")?;
        if address.is_broadcast() || address.is_multicast() {
            return Err("摄像头监听 IPv4 不能为广播或组播地址。".into());
        }
    }
    let resolution = get_val_or(&params["resolution"], "160x120");
    if !matches!(resolution.as_str(), "160x120" | "320x240" | "640x480" | "1920x1080") {
        return Err("摄像头分辨率须为 160x120、320x240、640x480 或 1920x1080。".into());
    }
    let mut numbers = Vec::new();
    for (key, default, min, max, integer) in [
        ("port", "8088", 1., 65_535., true),
        ("fps", "10", 1., 30., true),
        ("quality", "75", 1., 100., true),
        ("anisotropy", "1", 1., 4., true),
        ("fov_deg", "78", 10., 160., false),
        ("range_m", "120", 1., 2_000., false),
        ("x_m", "0", -100., 100., false),
        ("y_m", "0", -100., 100., false),
        ("z_m", "0", -100., 100., false),
        ("roll_deg", "0", -180., 180., false),
        ("pitch_deg", "0", -180., 180., false),
        ("yaw_deg", "0", -180., 180., false),
    ] {
        let text = get_val_or(&params[key], default);
        let value = text.parse::<f64>().map_err(|_| format!("摄像头参数无效：{key}"))?;
        if !value.is_finite() || value < min || value > max || (integer && value.fract() != 0.) {
            return Err(format!("摄像头参数范围错误：{key}"));
        }
        numbers.push((key, text));
    }
    let mut attrs = vec![("version", "1"), ("codec", codec.as_str()),
        ("ip", ip.as_str()), ("resolution", resolution.as_str())];
    let cpu = sensor_cpu(params, "摄像头")?;
    if let Some(cpu) = cpu.as_deref() {
        attrs.push(("cpu", cpu));
    }
    for (key, allowed) in [("renderer", ["raster", "compute"]), ("dma", ["on", "off"])] {
        if let Some(value) = params[key].as_str() {
            if !allowed.contains(&value) {
                return Err(format!("摄像头参数无效：{key}"));
            }
            attrs.push((key, value));
        }
    }
    attrs.extend(numbers.iter().map(|(key, value)| (*key, value.as_str())));
    Ok(maybe_disabled(xml_element("network_camera", &attrs, None, 0), params, 0))
}

fn build_external_reactions(groups: &std::collections::HashMap<String, Vec<&Value>>) -> String {
    let mut children=Vec::new();
    for node in groups.get("moving_platform").into_iter().flatten() {
        let p=get_params(node);let name=get_val_or(&p["name"],"移动平台起降");
        let version=get_val_or(&p["version"],"1");let mut properties=Vec::new();
        if let Some(params)=p.as_object() {for (key,value) in params {
            if key.starts_with("moving-platform/") || key.starts_with("guide-rail/") || key.starts_with("scenario/") {
                if let Some(value) = get_val(value) {
                    // Older v1 engines reject unknown properties. Keep zero tilt implicit.
                    if matches!(key.as_str(), "moving-platform/fixed-pitch-deg" | "moving-platform/fixed-roll-deg")
                        && value.parse::<f64>() == Ok(0.0)
                    {
                        continue;
                    }
                    properties.push(xml_element("property", &[("value", &value)], Some(key), 2));
                }
            }
        }}
        let xml=xml_element_raw("moving_platform",&[("name",&name),("version",&version)],Some(&properties.join("\n")),1);
        children.push(maybe_disabled(xml,p,1));
    }
    xml_element_raw("external_reactions", &[], Some(&children.join("\n")), 0)
}

fn internal_factor_tables(config: &Value, dimension: &str, level: usize) -> String {
    config.get("tables").and_then(Value::as_array).into_iter().flatten()
        .filter_map(|table| {
            let name = table.get("name")?.as_str()?;
            let expression = table.get("expression")?;
            let data = if dimension == "2D" {
                table_data_2d_to_xml(expression, level + 1)
            } else {
                table_data_1d_to_xml(expression, level + 1)
            };
            Some(xml_element_raw("table", &[("name", name), ("type", "internal")], Some(&data), level))
        }).collect::<Vec<_>>().join("\n")
}

fn append_propeller_aero(params: &Value, level: usize, lines: &mut Vec<String>) {
    let aero = &params["propeller_aero"];
    if let Some(coefficient) = aero["diskDragCoefficient"].as_f64() {
        lines.push(xml_element("disk-drag-coefficient", &[], Some(&fmt_num(coefficient)), level));
    }
    if let Some(ground) = aero.get("groundEffect").filter(|ground| ground.is_object()) {
        let ratio = ground["maxCrossflowRatio"].as_f64().map(fmt_num);
        let attrs = ratio.as_deref().map(|value| vec![("max-crossflow-ratio", value)]).unwrap_or_default();
        let tables = internal_factor_tables(ground, "1D", level + 1);
        lines.push(xml_element_raw("ground-effect", &attrs, Some(&tables), level));
    }
}

fn build_propulsion(
    groups: &std::collections::HashMap<String, Vec<&Value>>,
    input: &Value,
) -> Result<String, String> {
    let mut lines = vec![];

    let mut engine_nodes = groups.get("engine").cloned().unwrap_or_default();
    let propeller_nodes = groups.get("propeller").cloned().unwrap_or_default();
    let fuel_tank_nodes = groups.get("fuel_tank").cloned().unwrap_or_default();
    let edges = input.get("edges").and_then(|v| v.as_array());
    let source_projection = input["propulsionSourceProjection"].as_bool() == Some(true);
    engine_nodes.sort_by_key(|node| get_params(node)["_propulsion_inline"].as_bool() != Some(true));

    // Engines
    for eng in &engine_nodes {
        let p = get_params(eng);
        let mut eng_lines = vec![];

        // Mounting vectors belong to the aircraft's engine declaration, even
        // when the engine's scalar parameters live in a referenced file.
        for (tag, fields, unit) in [
            ("location", ["x", "y", "z"], "IN"),
            ("orient", ["roll", "pitch", "yaw"], "DEG"),
        ] {
            if let Some(vector) = p.get(tag).and_then(Value::as_object) {
                let fallback = ["x", "y", "z"];
                let values = fields.iter().enumerate().map(|(index, field)| {
                    let value = vector.get(*field).or_else(|| vector.get(fallback[index]))
                        .and_then(Value::as_f64).unwrap_or(0.0);
                    xml_simple(field, &fmt_num(value), None, 3)
                }).collect::<Vec<_>>().join("\n");
                eng_lines.push(xml_element_raw(tag, &[("unit", vector.get("unit").and_then(Value::as_str).unwrap_or(unit))], Some(&values), 2));
            }
        }

        // Feed tanks
        if let Some(feed) = p.get("feed") {
            let feeds: Vec<String> = if let Some(s) = feed.as_str() {
                s.split(',').map(|s| s.trim().to_string()).collect()
            } else {
                vec![val_to_str(feed)]
            };
            for f in &feeds {
                if !f.is_empty() {
                    eng_lines.push(xml_element("feed", &[], Some(f), 2));
                }
            }
        }

        // Thruster (nested propeller)
        {
            let mut thr_lines = vec![];

            // Find connected propeller
            let prop_node = propeller_nodes.iter().find(|pr| {
                edges.map_or(false, |es| {
                    es.iter().any(|e| {
                        let src = e.get("source").and_then(|v| v.as_str()).unwrap_or("");
                        let tgt = e.get("target").and_then(|v| v.as_str()).unwrap_or("");
                        let eng_id = eng.get("id").and_then(|v| v.as_str()).unwrap_or("");
                        let pr_id = pr.get("id").and_then(|v| v.as_str()).unwrap_or("");
                        (src == eng_id && tgt == pr_id) || (src == pr_id && tgt == eng_id)
                    })
                })
            });

            let pp = prop_node.map(|pr| get_params(pr)).unwrap_or(&Value::Null);

            if !pp.is_null() {
                let thruster_file = pp["file"].as_str().filter(|file| !file.is_empty())
                    .or_else(|| p["thruster_file"].as_str().filter(|file| !file.is_empty()));
                if let Some(loc) = pp.get("location").and_then(|v| v.as_object()) {
                    let x = loc.get("x").and_then(|v| v.as_f64());
                    let y = loc.get("y").and_then(|v| v.as_f64());
                    let z = loc.get("z").and_then(|v| v.as_f64());
                    let unit = loc.get("unit").and_then(|v| v.as_str());
                    thr_lines.push(xml_location(x, y, z, unit, "location", 3));
                }
                if let Some(orient) = pp["orient"].as_object() {
                    let angles = ["roll", "pitch", "yaw"].iter().map(|axis| {
                        xml_simple(axis, &fmt_num(orient.get(*axis).and_then(Value::as_f64).unwrap_or(0.0)), None, 4)
                    }).collect::<Vec<_>>().join("\n");
                    let unit = orient.get("unit").and_then(Value::as_str).unwrap_or("DEG");
                    thr_lines.push(xml_element_raw("orient", &[("unit", unit)], Some(&angles), 3));
                }
                if let Some(s) = pp.get("sense").map(|v| val_to_str(v)) {
                    if !s.is_empty() {
                        thr_lines.push(xml_element("sense", &[], Some(&s), 3));
                    }
                }
                if let Some(s) = pp.get("p_factor").map(|v| val_to_str(v)) {
                    if !s.is_empty() {
                        thr_lines.push(xml_element("p_factor", &[], Some(&s), 3));
                    }
                }
                append_propeller_aero(pp, 3, &mut thr_lines);
                if let Some(file) = thruster_file {
                    eng_lines.push(xml_element_raw("thruster", &[("file", file)], Some(&thr_lines.join("\n")), 2));
                } else {
                    if let Some(v) = pp.get("diameter") {
                        thr_lines.push(xml_simple("diameter", &get_val_or(v, ""), get_unit(v).as_deref(), 3));
                    }
                    for tag in ["numblades", "gearratio"] {
                        if let Some(value) = pp.get(tag).map(val_to_str).filter(|value| !value.is_empty()) {
                            thr_lines.push(xml_element(tag, &[], Some(&value), 3));
                        }
                    }
                    for table in pp["tables"].as_array().into_iter().flatten() {
                        if let Some(expression) = table.get("expression") {
                            thr_lines.push(expr_to_xml(expression, 3));
                        }
                    }
                    eng_lines.push(xml_element_raw("thruster", &[], Some(&thr_lines.join("\n")), 2));
                }
            } else {
                // No propeller connected
                if let Some(tf) = p.get("thruster_file").and_then(|v| v.as_str()) {
                    if !tf.is_empty() {
                        eng_lines.push(xml_element("thruster", &[("file", tf)], None, 2));
                    } else {
                        eng_lines.push(xml_element("thruster", &[], None, 2));
                    }
                } else {
                    eng_lines.push(xml_element("thruster", &[], None, 2));
                }
            }
        }

        let mut eng_attrs = vec![];
        if let Some(f) = p.get("file").and_then(|v| v.as_str()) {
            if !f.is_empty() {
                eng_attrs.push(("file", f));
            }
        }
        if let Some(n) = p.get("name").and_then(|v| v.as_str()) {
            if !n.is_empty() {
                eng_attrs.push(("name", n));
            }
        }
        if source_projection && p["_propulsion_inline"].as_bool() == Some(true) {
            eng_attrs.push(("_editor_inline", "1"));
        }
        lines.push(maybe_disabled(xml_element_raw(
            "engine",
            &eng_attrs,
            Some(&eng_lines.join("\n")),
            1,
        ), p, 1));
    }

    // Propellers (standalone, not linked to engine)
    for prop in &propeller_nodes {
        let linked = edges.map_or(false, |es| {
            let prop_id = prop.get("id").and_then(|v| v.as_str()).unwrap_or("");
            es.iter().any(|e| {
                let src = e.get("source").and_then(|v| v.as_str()).unwrap_or("");
                let tgt = e.get("target").and_then(|v| v.as_str()).unwrap_or("");
                (src == prop_id && engine_nodes.iter().any(|en| {
                    en.get("id").and_then(|v| v.as_str()).unwrap_or("") == tgt
                })) || (tgt == prop_id && engine_nodes.iter().any(|en| {
                    en.get("id").and_then(|v| v.as_str()).unwrap_or("") == src
                }))
            })
        });
        if linked {
            continue;
        }

        let p = get_params(prop);
        let mut prop_lines = vec![];
        let mut attrs = vec![];
        if source_projection && p["_propulsion_inline"].as_bool() == Some(true) {
            attrs.push(("_editor_inline", "1"));
        }

        if let Some(loc) = p.get("location").and_then(|v| v.as_object()) {
            let x = loc.get("x").and_then(|v| v.as_f64());
            let y = loc.get("y").and_then(|v| v.as_f64());
            let z = loc.get("z").and_then(|v| v.as_f64());
            let unit = loc.get("unit").and_then(|v| v.as_str());
            prop_lines.push(xml_location(x, y, z, unit, "location", 2));
        }
        if let Some(s) = p.get("sense").map(|v| val_to_str(v)) {
            if !s.is_empty() {
                prop_lines.push(xml_element("sense", &[], Some(&s), 2));
            }
        }
        if let Some(s) = p.get("p_factor").map(|v| val_to_str(v)) {
            if !s.is_empty() {
                prop_lines.push(xml_element("p_factor", &[], Some(&s), 2));
            }
        }
        append_propeller_aero(p, 2, &mut prop_lines);
        if let Some(v) = p.get("diameter") {
            prop_lines.push(xml_simple(
                "diameter",
                &get_val_or(v, ""),
                get_unit(v).as_deref(),
                2,
            ));
        }
        if let Some(s) = p.get("numblades").map(|v| val_to_str(v)) {
            if !s.is_empty() {
                prop_lines.push(xml_element("numblades", &[], Some(&s), 2));
            }
        }
        if let Some(s) = p.get("gearratio").map(|v| val_to_str(v)) {
            if !s.is_empty() {
                prop_lines.push(xml_element("gearratio", &[], Some(&s), 2));
            }
        }

        let tbls = p
            .get("tables")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        if !tbls.is_empty() {
            for t in &tbls {
                if let Some(expr) = t.get("expression") {
                    prop_lines.push(expr_to_xml(expr, 2));
                }
            }
            lines.push(xml_element_raw(
                "thruster",
                &attrs,
                Some(&prop_lines.join("\n")),
                1,
            ));
        } else {
            if let Some(f) = p.get("file").and_then(|v| v.as_str()) {
                if !f.is_empty() {
                    attrs.push(("file", f));
                }
            }
            lines.push(xml_element_raw(
                "thruster",
                &attrs,
                Some(&prop_lines.join("\n")),
                1,
            ));
        }
    }

    // Fuel tanks
    for tank in &fuel_tank_nodes {
        let p = get_params(tank);
        let mut tank_lines = vec![];

        if let Some(loc) = p.get("location").and_then(|v| v.as_object()) {
            let x = loc.get("x").and_then(|v| v.as_f64());
            let y = loc.get("y").and_then(|v| v.as_f64());
            let z = loc.get("z").and_then(|v| v.as_f64());
            let unit = loc.get("unit").and_then(|v| v.as_str()).unwrap_or("IN");
            tank_lines.push(xml_location(x, y, z, Some(unit), "location", 2));
        }
        if let Some(v) = p.get("capacity") {
            tank_lines.push(xml_simple(
                "capacity",
                &get_val_or(v, ""),
                Some(&get_unit_or(v, "LBS")),
                2,
            ));
        }
        if let Some(v) = p.get("contents") {
            tank_lines.push(xml_simple(
                "contents",
                &get_val_or(v, ""),
                Some(&get_unit_or(v, "LBS")),
                2,
            ));
        }

        let mut tank_attrs = vec![("type", "FUEL")];
        if let Some(name) = p.get("name").and_then(|v| v.as_str()) {
            if !name.is_empty() {
                tank_attrs.push(("name", name));
            }
        }
        if source_projection && p["_propulsion_inline"].as_bool() == Some(true) {
            tank_attrs.push(("_editor_inline", "1"));
        }
        lines.push(xml_element_raw(
            "tank",
            &tank_attrs,
            Some(&tank_lines.join("\n")),
            1,
        ));
    }

    let battery = &input["aircraft"]["battery"];
    if battery.is_object() {
        let mut attrs: Vec<_> = ["name", "file"].into_iter()
            .filter_map(|attr| battery[attr].as_str().filter(|value| !value.is_empty()).map(|value| (attr, value)))
            .collect();
        if source_projection && battery["inline"].as_bool() == Some(true) {
            attrs.push(("_editor_inline", "1"));
        }
        let mut fields: Vec<_> = [
            ("capacity-ah", "capacityAh"),
            ("empty-voltage-v", "emptyVoltageV"),
            ("full-voltage-v", "fullVoltageV"),
            ("initial-soc", "initialSoc"),
            ("internal-resistance-ohm", "internalResistanceOhm"),
            ("discharge-c-rate", "dischargeCRate"),
        ].into_iter().filter_map(|(tag, key)| battery[key].as_f64()
            .map(|value| xml_element(tag, &[], Some(&fmt_num(value)), 2))).collect();
        if let Some(enabled) = battery["unlimitedEndurance"].as_bool() {
            fields.push(xml_element("unlimited-endurance", &[], Some(if enabled { "true" } else { "false" }), 2));
        }
        if let Some(supply) = battery["unlimitedEnduranceVoltageV"].as_f64() {
            if supply <= 0.0 || !supply.is_finite() {
                return Err("固定供电电压须为大于 0 的有限数。".into());
            }
            let scope = battery["unlimitedEnduranceInstances"].as_str();
            let mut voltage_attrs = Vec::new();
            if let Some(instances) = scope {
                if instances.trim().is_empty() || !instances.split_whitespace().all(|id|
                    id.bytes().all(|byte| byte.is_ascii_digit()) &&
                    id.parse::<u8>().is_ok_and(|id| (1..=32).contains(&id))
                ) {
                    return Err("固定电压适用实例须为 01～32 的编号，多个编号用空格分隔。".into());
                }
                voltage_attrs.push(("instances", instances.trim()));
            }
            fields.push(xml_element("unlimited-endurance-voltage-v", &voltage_attrs, Some(&fmt_num(supply)), 2));
        }
        lines.push(xml_element_raw("battery", &attrs, Some(&fields.join("\n")), 1));
    }

    if let Some(pairs) = input["aircraft"]["coaxialPairs"].as_array() {
        let engine_indices: std::collections::HashMap<_, _> = engine_nodes.iter()
            .filter(|node| get_params(node)["disabled"].as_bool() != Some(true))
            .enumerate().filter_map(|(index, node)| Some((node["id"].as_str()?, index))).collect();
        let mut paired = std::collections::HashSet::new();
        for pair in pairs {
            let index = |role: &str| pair[role].as_str().and_then(|id| engine_indices.get(id));
            let (Some(first), Some(second)) = (index("firstEngineId"), index("secondEngineId")) else {
                return Err("共轴配对引用了已删除或禁用的发动机。".into());
            };
            if !paired.insert(*first) || !paired.insert(*second) {
                return Err("每台发动机只能加入一组共轴配对。".into());
            }
            let (first, second) = (first.to_string(), second.to_string());
            let strength = pair["strength"].as_f64().map(fmt_num);
            let flow = pair["maxFlowRatio"].as_f64().map(fmt_num);
            let mut attrs = vec![("first", first.as_str()), ("second", second.as_str())];
            if let Some(value) = strength.as_deref() { attrs.push(("strength", value)); }
            if let Some(value) = flow.as_deref() { attrs.push(("max-flow-ratio", value)); }
            if source_projection && pair["inline"].as_bool() == Some(true) {
                attrs.push(("_editor_inline", "1"));
            }
            let tables = internal_factor_tables(pair, "2D", 2);
            lines.push(xml_element_raw("coaxial-pair", &attrs, Some(&tables), 1));
        }
    }

    let content = if lines.is_empty() {
        String::new()
    } else {
        lines.join("\n")
    };
    Ok(xml_element_raw("propulsion", &[], Some(&content), 0))
}

fn build_system_references(groups: &std::collections::HashMap<String, Vec<&Value>>) -> String {
    let system_nodes = match groups.get("system") {
        Some(n) => n,
        None => return String::new(),
    };

    let mut lines = vec![];
    for sys in system_nodes {
        let p = get_params(sys);
        // The editor stores imported child files in referencePath/_source_file
        // as well as in the legacy `file` field.  Always emit a file-backed
        // reference when any of these fields is present; otherwise the child
        // signal graph gets inlined into the aircraft XML.
        let file = p.get("file").and_then(|v| v.as_str())
            .or_else(|| p.get("referencePath").and_then(|v| v.as_str()))
            .or_else(|| p.get("_source_file").and_then(|v| v.as_str()))
            .unwrap_or("");

        // A file-backed system is represented in the aircraft XML only by
        // its reference. Its channels/properties are serialized into the
        // referenced systems XML by the per-file generator.
        let name = p.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let mut attrs = if !file.is_empty() { vec![("file", file)] }
            else if !name.is_empty() { vec![("name", name)] } else { vec![] };
        if let Some(phase) = p.get("sample_phase").and_then(Value::as_str) {
            attrs.push(("sample_phase", phase));
        }
        if p.get("file").and_then(|v| v.as_str()).map(|v| !v.is_empty()).unwrap_or(false) {
            lines.push(maybe_disabled(xml_element("system", &attrs, None, 1), p, 1));
            continue;
        }

        let mut content = serialize_system_properties(p, 2);
        content.extend(serialize_system_signals(p));
        let body = content.join("\n");

        if body.trim().is_empty() {
            lines.push(maybe_disabled(xml_element("system", &attrs, None, 1), p, 1));
        } else {
            lines.push(maybe_disabled(xml_element_raw("system", &attrs, Some(&body), 1), p, 1));
        }
    }

    lines.join("\n")
}

fn build_flight_control(groups: &std::collections::HashMap<String, Vec<&Value>>) -> String {
    let fc_nodes = match groups.get("flight_control") {
        Some(n) => n,
        None => return String::new(),
    };

    let mut lines = vec![];
    for node in fc_nodes {
        let p = get_params(node);
        let file = p.get("file").and_then(|v| v.as_str())
            .or_else(|| p.get("referencePath").and_then(|v| v.as_str()))
            .or_else(|| p.get("_source_file").and_then(|v| v.as_str()))
            .unwrap_or("");
        let name = p
            .get("name")
            .and_then(|v| v.as_str())
            .or_else(|| {
                node.get("data")
                    .and_then(|d| d.get("label"))
                    .and_then(|v| v.as_str())
            })
            .unwrap_or("");

        if !file.is_empty() {
            lines.push(maybe_disabled(xml_element("flight_control", &[("file", file)], None, 1), p, 1));
            continue;
        }

        let mut body = String::new();

        let properties = p.get("properties");
        if let Some(props) = properties {
            let prop_list: Vec<String> = if let Some(s) = props.as_str() {
                s.split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect()
            } else if let Some(a) = props.as_array() {
                a.iter().map(|v| val_to_str(v)).collect()
            } else {
                vec![]
            };
            let prop_xmls: Vec<String> = prop_list
                .iter()
                .map(|prop| xml_element("property", &[], Some(prop), 2))
                .collect();
            if !prop_xmls.is_empty() {
                body = prop_xmls.join("\n");
            }
        }

        let ch_xml = serialize_channel_blocks(p).join("\n");
        if !ch_xml.is_empty() {
            if !body.is_empty() && !body.ends_with('\n') {
                body.push('\n');
            }
            body.push_str(&ch_xml);
        }

        let mut attrs = vec![];
        if !file.is_empty() {
            attrs.push(("file", file));
        } else if !name.is_empty() {
            attrs.push(("name", name));
        }
        lines.push(maybe_disabled(xml_element_raw("flight_control", &attrs, if body.trim().is_empty() { None } else { Some(&body) }, 1), p, 1));
    }

    lines.join("\n\n")
}

fn build_aerodynamics(groups: &std::collections::HashMap<String, Vec<&Value>>) -> String {
    let aero_nodes = match groups.get("aero_coefficients") {
        Some(n) => n,
        None => return xml_element("aerodynamics", &[], None, 0),
    };

    // Collect (axis, xml_string) pairs
    let mut func_entries: Vec<(String, String)> = vec![];

    let mut declarations = Vec::new();
    for aero in aero_nodes {
        let p = get_params(aero);
        if let Some(drag) = p.get("distributed_drag").filter(|v| v.is_object()) {
            declarations.push(component_property_xml("distributed_drag", drag, 1));
            if let Some(properties) = drag.get("properties").and_then(Value::as_array) {
                for field in properties {
                    declarations.push(component_property_xml("property", field, 1));
                }
            }
        }
        let raw_coeffs = p
            .get("coefficients")
            .and_then(|v| v.as_str())
            .unwrap_or("[]");
        let coeffs: Vec<Value> = serde_json::from_str(raw_coeffs).unwrap_or_default();

        for c in &coeffs {
            let func_name = match c.get("name").and_then(|v| v.as_str()) {
                Some(n) if !n.is_empty() => n,
                _ => continue,
            };

            let axis = c.get("axis").and_then(|v| v.as_str()).unwrap_or("LIFT")
                .trim().to_ascii_uppercase();
            let depth = if axis.is_empty() { 1 } else { 2 };
            let body_depth = depth + 1;

            let body_xml = if let Some(expr) = c.get("expression") {
                expr_to_xml(expr, body_depth)
            } else {
                // Legacy flat format
                let table_type = c.get("tableType").and_then(|v| v.as_str()).unwrap_or("");
                if table_type == "constant" {
                    let val = c
                        .get("value")
                        .map(|v| val_to_str(v))
                        .unwrap_or_else(|| "0".into());
                    xml_element("value", &[], Some(&val), body_depth)
                } else if table_type == "1D" || table_type == "2D" || table_type == "3D" {
                    let var1 = c
                        .get("var1")
                        .and_then(|v| v.as_str())
                        .unwrap_or("aero/alpha-rad");
                    let table_expr = serde_json::json!({
                        "kind": "table",
                        "tableType": table_type,
                        "var1": var1,
                        "var2": c.get("var2").and_then(|v| v.as_str()).unwrap_or(""),
                        "var3": c.get("var3").and_then(|v| v.as_str()).unwrap_or(""),
                        "data": c.get("data").unwrap_or(&serde_json::json!([[0]])),
                        "breakpoints1": c.get("breakpoints1").unwrap_or(&serde_json::json!([0])),
                        "breakpoints2": c.get("breakpoints2").unwrap_or(&serde_json::json!([])),
                        "breakpoints3": c.get("breakpoints3").unwrap_or(&serde_json::json!([])),
                    });
                    let mut prod_lines = vec![];
                    prod_lines.push(xml_element("property", &[], Some(var1), body_depth + 1));
                    prod_lines.push(expr_to_xml(&table_expr, body_depth + 1));
                    xml_element("product", &[], Some(&prod_lines.join("\n")), body_depth)
                } else {
                    xml_element("value", &[], Some("0"), body_depth)
                }
            };

            let desc_xml = c
                .get("description")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(|d| xml_element("description", &[], Some(d), body_depth));

            let mut func_content_parts = vec![];
            if let Some(ref d) = desc_xml {
                func_content_parts.push(d.clone());
            }
            func_content_parts.push(body_xml);
            let func_content = func_content_parts.join("\n");

            let mut attrs = vec![("name", func_name)];
            if c["applyAtCg"] == true { attrs.push(("apply_at_cg", "true")); }
            let func_xml = xml_element_raw("function", &attrs, Some(&func_content), depth);
            func_entries.push((axis, maybe_disabled(func_xml, c, depth)));
        }
    }

    // Group by axis
    let mut axis_groups: std::collections::BTreeMap<String, Vec<String>> =
        std::collections::BTreeMap::new();
    for (axis, xml) in func_entries {
        axis_groups.entry(axis).or_default().push(xml);
    }

    let mut axis_blocks = declarations;
    axis_blocks.extend(axis_groups.remove("").unwrap_or_default());
    for (axis_name, funcs) in &axis_groups {
        axis_blocks.push(xml_element_raw(
            "axis",
            &[("name", axis_name)],
            Some(&funcs.join("\n")),
            1,
        ));
    }

    let content = axis_blocks.join("\n");
    xml_element_raw("aerodynamics", &[], Some(&content), 0)
}

fn build_output(groups: &std::collections::HashMap<String, Vec<&Value>>) -> String {
    let mut output_nodes = groups.get("output").cloned().unwrap_or_default();
    output_nodes.extend(groups.get("uavcan").cloned().unwrap_or_default());
    if output_nodes.is_empty() && groups.get("serial_hil").map_or(true, |nodes| nodes.is_empty()) {
        return String::new();
    }

    let mut blocks = vec![];
    for serial in groups.get("serial_hil").cloned().unwrap_or_default() {
        let p = get_params(serial);
        for (message_type, rate_key, properties_key) in [
            ("HIL_SENSOR", "sensor_rate", "sensor_properties"),
            ("HIL_GPS", "gps_rate", "gps_properties"),
        ] {
            let mut attrs = vec![
                ("name".to_string(), val_to_str(p.get("name").unwrap_or(&Value::Null))),
                ("type".to_string(), message_type.to_string()),
                ("transport".to_string(), "SERIAL".to_string()),
            ];
            for key in ["device", "baud", "data_bits", "parity", "stop_bits", "flow_control",
                        "mavlink_version", "system_id", "component_id"] {
                if let Some(value) = p.get(key) { attrs.push((key.to_string(), val_to_str(value))); }
            }
            if let Some(value) = p.get(rate_key) { attrs.push(("rate".to_string(), val_to_str(value))); }
            if message_type == "HIL_SENSOR" {
                append_imu_rotation(p, &mut attrs);
            }
            let lines = p.get(properties_key).and_then(Value::as_str).unwrap_or("")
                .split(',').map(str::trim).filter(|value| !value.is_empty())
                .map(|property| xml_element("property", &[], Some(property), 1))
                .collect::<Vec<_>>().join("\n");
            let refs = attrs.iter().filter(|(_, value)| !value.is_empty())
                .map(|(key, value)| (key.as_str(), value.as_str())).collect::<Vec<_>>();
            blocks.push(xml_element_raw("output", &refs, Some(&lines), 0));
        }
    }
    for out in output_nodes {
        let p = get_params(out);
        let mut out_lines = vec![];
        let output_type = p.get("type").and_then(Value::as_str).unwrap_or("");

        let data_groups = [
            "simulation", "atmosphere", "massprops", "rates", "velocities", "forces", "moments",
            "position", "propulsion", "aerosurfaces", "fcs", "ground_reactions", "coefficients",
        ];
        for group in &data_groups {
            if let Some(v) = p.get(*group) {
                let s = val_to_str(v);
                if !s.is_empty() {
                    out_lines.push(xml_element(group, &[], Some(&s), 1));
                }
            }
        }

        // The HIL property controls shown in the editor must become the
        // ordered properties consumed by FGHILOutput.  Imported older XML
        // without those controls keeps its original property list below.
        let hil_keys: &[&str] = match output_type {
            "HIL_SENSOR" => &[
                "hil_imu_accel_x", "hil_imu_accel_y", "hil_imu_accel_z",
                "hil_imu_gyro_x", "hil_imu_gyro_y", "hil_imu_gyro_z",
                "hil_imu_mag_x", "hil_imu_mag_y", "hil_imu_mag_z",
                "hil_pressure_abs", "hil_pressure_diff", "hil_pressure_alt",
            ],
            "HIL_GPS" => &[
                "hil_gps_lat", "hil_gps_lon", "hil_gps_alt",
                "hil_gps_vn", "hil_gps_ve", "hil_gps_vn", "hil_gps_ve", "hil_gps_vd",
            ],
            _ => &[],
        };
        let viztra_keys = ["viztra_north", "viztra_east", "viztra_down"];
        let legacy_properties: Vec<&str> = p.get("properties").and_then(Value::as_str)
            .unwrap_or("").split(',').map(str::trim).filter(|value| !value.is_empty())
            .collect();
        let hil_properties: Vec<&str> = hil_keys.iter().enumerate()
            .map(|(index, key)| {
                // GPS slots 3 and 4 may carry legacy speed/course fields.
                // FGHILOutput reads velocity from slots 5..7, so preserve
                // those two older fields when editing an imported model.
                if output_type == "HIL_GPS" && (index == 3 || index == 4)
                    && legacy_properties.len() >= 8 {
                    return legacy_properties[index];
                }
                let legacy_index = if output_type == "HIL_GPS" && legacy_properties.len() == 6
                    && index >= 5 { index - 2 } else { index };
                p.get(*key).and_then(Value::as_str).map(str::trim)
                    .filter(|value| !value.is_empty())
                    .or_else(|| legacy_properties.get(legacy_index).copied())
                    .unwrap_or("")
            })
            .collect();
        if matches!(output_type, "VIZTRA_UDP_JSON" | "VIZTRA_UDP_QGC") {
            for (index, key) in viztra_keys.iter().enumerate() {
                let property = p.get(*key).and_then(Value::as_str).map(str::trim)
                    .filter(|value| !value.is_empty())
                    .or_else(|| legacy_properties.get(index).copied())
                    .unwrap_or("");
                if !property.is_empty() {
                    out_lines.push(xml_element("property", &[], Some(property), 1));
                }
            }
        } else if !hil_properties.is_empty() && hil_properties.iter().all(|value| !value.is_empty()) {
            for property in hil_properties {
                out_lines.push(xml_element("property", &[], Some(property), 1));
            }
            if output_type == "HIL_SENSOR" {
                if let Some(temperature) = p.get("hil_temperature").and_then(Value::as_str)
                    .map(str::trim).filter(|value| !value.is_empty())
                    .or_else(|| legacy_properties.get(12).copied())
                {
                    out_lines.push(xml_element("property", &[], Some(temperature), 1));
                }
            }
        } else if let Some(props) = p.get("properties") {
            let prop_list: Vec<String> = if let Some(s) = props.as_str() {
                s.split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect()
            } else if let Some(a) = props.as_array() {
                a.iter()
                    .map(|v| {
                        if v.is_object() {
                            v.get("name")
                                .and_then(|n| n.as_str())
                                .unwrap_or("")
                                .to_string()
                        } else {
                            val_to_str(v)
                        }
                    })
                    .collect()
            } else {
                vec![]
            };
            for prop in &prop_list {
                if !prop.is_empty() {
                    out_lines.push(xml_element("property", &[], Some(prop), 1));
                }
            }
        }

        let mut attrs: Vec<(String, String)> = vec![];
        if let Some(n) = p.get("name").and_then(|v| v.as_str()) {
            if !n.is_empty() {
                attrs.push(("name".to_string(), n.to_string()));
            }
        }
        let component_type = out
            .get("data")
            .and_then(|d| d.get("componentType"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if component_type != "uavcan" {
          if let Some(t) = p.get("type").and_then(|v| v.as_str()) {
            if !t.is_empty() {
                attrs.push(("type".to_string(), t.to_string()));
            }
          }
        }
        if component_type == "uavcan" {
            attrs.push(("type".to_string(), "UAVCAN".to_string()));
            for key in ["interface", "node_id", "subject_id", "dsdl_path", "dsdl_type", "sensor_type"] {
                if let Some(value) = p.get(key) {
                    let text = val_to_str(value);
                    if !text.is_empty() {
                        attrs.push((key.to_string(), text));
                    }
                }
            }
        }
        if let Some(port) = p.get("port") {
            let s = val_to_str(port);
            if !s.is_empty() {
                attrs.push(("port".to_string(), s));
            }
        }
        if let Some(rate) = p.get("rate") {
            let s = val_to_str(rate);
            if !s.is_empty() {
                attrs.push(("rate".to_string(), s));
            }
        }
        if matches!(output_type, "VIZTRA_UDP_JSON" | "VIZTRA_UDP_QGC") {
            if let Some(host) = p.get("host").and_then(Value::as_str) {
                if !host.trim().is_empty() { attrs.push(("host".to_string(), host.trim().to_string())); }
            }
        } else if matches!(output_type, "HIL_SENSOR" | "HIL_GPS") {
            if output_type == "HIL_SENSOR" {
                append_imu_rotation(p, &mut attrs);
            }
            let transport = p.get("transport").and_then(Value::as_str).unwrap_or("UDP");
            let serial = transport == "SERIAL";
            if serial || transport == "AUTO" {
                attrs.push(("transport".to_string(), transport.to_string()));
                attrs.push(("editor_module".to_string(), "output".to_string()));
                for key in ["device", "baud"] {
                    if let Some(value) = p.get(key) {
                        let text = val_to_str(value);
                        if !text.is_empty() { attrs.push((key.to_string(), text)); }
                    }
                }
            }
            if !serial {
                if let Some(host) = p.get("host").and_then(Value::as_str) {
                    if !host.trim().is_empty() { attrs.push(("host".to_string(), host.trim().to_string())); }
                }
            }
        }

        let attr_refs: Vec<(&str, &str)> = attrs
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();

        blocks.push(xml_element_raw(
            "output",
            &attr_refs,
            Some(&out_lines.join("\n")),
            0,
        ));
    }
    blocks.join("\n\n")
}

fn append_imu_rotation(params: &Value, attrs: &mut Vec<(String, String)>) {
    if let Some(value) = params.get("imu_rotation") {
        let rotation = val_to_str(value);
        if !rotation.trim().is_empty() {
            attrs.push(("imu_rotation".to_string(), rotation.trim().to_string()));
        }
    }
}

fn append_hil_timing_attributes(params: &Value, attrs: &mut Vec<(String, String)>) {
    for key in ["latency_rx_gap_ms", "latency_probe_axis",
                "latency_probe_positive_channel", "latency_probe_negative_channel"] {
        if let Some(value) = params.get(key) {
            let text = val_to_str(value);
            if !text.is_empty() { attrs.push((key.to_string(), text)); }
        }
    }
}

fn build_input(groups: &std::collections::HashMap<String, Vec<&Value>>) -> String {
    let input_nodes = groups.get("input").cloned().unwrap_or_default();
    let mut blocks = Vec::new();
    for serial in groups.get("serial_hil").cloned().unwrap_or_default() {
        let p = get_params(serial);
        let mut attrs = vec![
            ("name".to_string(), val_to_str(p.get("name").unwrap_or(&Value::Null))),
            ("type".to_string(), "HIL_ACTUATOR_CONTROLS".to_string()),
            ("transport".to_string(), "SERIAL".to_string()),
        ];
        for key in ["device", "baud", "data_bits", "parity", "stop_bits", "flow_control", "mavlink_version"] {
            if let Some(value) = p.get(key) { attrs.push((key.to_string(), val_to_str(value))); }
        }
        if let Some(rate) = p.get("actuator_rate") { attrs.push(("rate".to_string(), val_to_str(rate))); }
        append_hil_timing_attributes(p, &mut attrs);
        let lines = p.get("actuator_properties").and_then(Value::as_str).unwrap_or("")
            .split(',').map(str::trim).filter(|value| !value.is_empty())
            .map(|property| xml_element("property", &[], Some(property), 1))
            .collect::<Vec<_>>().join("\n");
        let refs = attrs.iter().filter(|(_, value)| !value.is_empty())
            .map(|(key, value)| (key.as_str(), value.as_str())).collect::<Vec<_>>();
        blocks.push(xml_element_raw("input", &refs, Some(&lines), 0));
    }
    for input in input_nodes {
        let params = get_params(input);
        if params.get("type").and_then(Value::as_str) == Some("MAVLINK_FORWARD") { continue; }
        let mut attrs: Vec<(String, String)> = Vec::new();
        for key in ["name", "type", "port", "rate"] {
            if let Some(value) = params.get(key) {
                let text = val_to_str(value);
                if !text.is_empty() {
                    attrs.push((key.to_string(), text));
                }
            }
        }
        if params.get("type").and_then(Value::as_str) == Some("HIL_ACTUATOR_CONTROLS") {
            append_hil_timing_attributes(params, &mut attrs);
        }
        if params.get("type").and_then(Value::as_str) == Some("HIL_ACTUATOR_CONTROLS") &&
            matches!(params.get("transport").and_then(Value::as_str), Some("SERIAL") | Some("AUTO")) {
            attrs.push(("transport".to_string(), params["transport"].as_str().unwrap().to_string()));
            attrs.push(("editor_module".to_string(), "input".to_string()));
            for key in ["device", "baud"] {
                if let Some(value) = params.get(key) {
                    let text = val_to_str(value);
                    if !text.is_empty() { attrs.push((key.to_string(), text)); }
                }
            }
        }
        let mut lines = Vec::new();
        if let Some(properties) = params.get("properties") {
            let values: Vec<String> = properties.as_str()
                .map(|value| value.split(',').map(str::trim).filter(|value| !value.is_empty()).map(str::to_string).collect())
                .unwrap_or_default();
            for property in values {
                lines.push(xml_element("property", &[], Some(&property), 1));
            }
        }
        let attr_refs: Vec<(&str, &str)> = attrs.iter()
            .map(|(key, value)| (key.as_str(), value.as_str()))
            .collect();
        blocks.push(xml_element_raw("input", &attr_refs, Some(&lines.join("\n")), 0));
    }
    blocks.join("\n\n")
}

// ── Main generator ──────────────────────────────────────────────────────────

/// Generate JSBSim aircraft XML from a JSON graph.
pub fn generate_xml(data: &Value) -> Result<String, String> {
    let aircraft = data
        .get("aircraft")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({"name": "Unnamed Aircraft", "version": "1.0"}));
    let nodes = data
        .get("nodes")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let groups = group_nodes_by_type(&nodes);

    let mut sections = vec![];

    // XML declaration
    sections.push("<?xml version=\"1.0\"?>".to_string());

    // Root element attributes
    let name = aircraft
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("Unnamed Aircraft");
    /* JSBSim 1.3/2.x expects the aircraft configuration schema version,
     * not the legacy file-header SVN revision. */
    let version = "2.0";
    let release = aircraft.get("release").and_then(|v| v.as_str());

    let mut fdm_attrs = format!("name=\"{}\" version=\"{}\"", escape_xml(name), escape_xml(version));
    if let Some(rel) = release {
        fdm_attrs.push_str(&format!(" release=\"{}\"", escape_xml(rel)));
    }

    // Build sections
    let mut section_content = vec![];
    section_content.push(build_file_header(&aircraft));
    if let Some(urdf) = aircraft.get("urdf").and_then(Value::as_object) {
        let mut attrs = Vec::new();
        for key in ["file","backend","substeps","xyz","fixed_base"] {
            if let Some(s) = urdf.get(key).and_then(Value::as_str) {
                attrs.push((key,s));
            }
        }
        if urdf.len()!=attrs.len() || !urdf.contains_key("file") {
            return Err("Invalid <urdf> attributes".into());
        }
        section_content.push(xml_element("urdf",&attrs,None,0));
    }
    section_content.push(build_metrics(&groups));
    section_content.push(build_mass_balance(&groups));
    section_content.push(build_ground_reactions(&groups));
    section_content.push(build_external_reactions(&groups));
    section_content.push(build_propulsion(&groups, data)?);
    if let Some(nodes) = groups.get("mid360") {
        if nodes.iter().filter(|node| !get_params(node)["disabled"].as_bool().unwrap_or(false)).count() > 1 {
            return Err("每个飞机模型仅支持一个启用的 MID-360 部件。".into());
        }
        for node in nodes {
            section_content.push(build_mid360(get_params(node))?);
        }
    }
    if let Some(nodes) = groups.get("network_camera") {
        if nodes.iter().filter(|node| !get_params(node)["disabled"].as_bool().unwrap_or(false)).count() > 1 {
            return Err("每个飞机模型仅支持一个启用的摄像头部件。".into());
        }
        for node in nodes {
            section_content.push(build_network_camera(get_params(node))?);
        }
    }

    let system_refs = build_system_references(&groups);
    if !system_refs.is_empty() {
        section_content.push(system_refs);
    }

    let fc_xml = build_flight_control(&groups);
    if !fc_xml.is_empty() {
        section_content.push(fc_xml);
    }

    section_content.push(build_aerodynamics(&groups));

    let input_xml = build_input(&groups);
    if !input_xml.is_empty() {
        section_content.push(input_xml);
    }

    let output_xml = build_output(&groups);
    if !output_xml.is_empty() {
        section_content.push(output_xml);
    }

    let inner_xml = section_content.join("\n\n");

    sections.push(format!("<fdm_config {}>", fdm_attrs));
    sections.push(inner_xml);
    sections.push("</fdm_config>".to_string());

    Ok(sections.join("\n\n") + "\n")
}

/// Generate sub-file XML (engine, thruster, system).
pub fn generate_subfile_xml(
    file_type: &str,
    name: &str,
    params: &Value,
) -> Result<String, String> {
    let mut lines = vec!["<?xml version=\"1.0\"?>".to_string()];

    match file_type {
        "engine" => {
            let engine_type = params
                .get("engineType")
                .and_then(|v| v.as_str())
                .unwrap_or("piston");

            match engine_type {
                "piston" | "electric" => {
                    let mut content = vec![];
                    if let Some(v) = params.get("maxHP") {
                        content.push(xml_simple("maxhp", &val_to_str(v), None, 1));
                    }
                    if let Some(v) = params.get("displacement") {
                        content.push(xml_simple("displacement", &val_to_str(v), Some("IN3"), 1));
                    }
                    if let Some(v) = params.get("cycles") {
                        content.push(xml_simple("cycles", &val_to_str(v), None, 1));
                    }
                    if let Some(v) = params.get("bsfc") {
                        content.push(xml_simple("bsfc", &val_to_str(v), Some("LBS/HP*HR"), 1));
                    }
                    if let Some(v) = params.get("starterTorque") {
                        content.push(xml_simple("startertorque", &val_to_str(v), None, 1));
                    }
                    if let Some(v) = params.get("idleRPM") {
                        content.push(xml_simple("idlerpm", &val_to_str(v), None, 1));
                    }
                    if let Some(v) = params.get("maxRPM") {
                        content.push(xml_simple("maxrpm", &val_to_str(v), None, 1));
                    }
                    if let Some(v) = params.get("minMP") {
                        content.push(xml_simple("minmp", &val_to_str(v), Some("INHG"), 1));
                    }
                    if let Some(v) = params.get("maxMP") {
                        content.push(xml_simple("maxmp", &val_to_str(v), Some("INHG"), 1));
                    }
                    lines.push(xml_element(
                        "piston_engine",
                        &[("name", name)],
                        Some(&content.join("\n")),
                        0,
                    ));
                }
                "turbine" => {
                    let mut content = vec![];
                    if let Some(v) = params.get("maxThrust") {
                        content.push(xml_simple("maxthrust", &val_to_str(v), Some("LBS"), 1));
                    }
                    if let Some(v) = params.get("idleRPM") {
                        content.push(xml_simple("idlen1", &val_to_str(v), None, 1));
                    }
                    if let Some(v) = params.get("maxRPM") {
                        content.push(xml_simple("maxn1", &val_to_str(v), None, 1));
                    }
                    lines.push(xml_element(
                        "turbine_engine",
                        &[("name", name)],
                        Some(&content.join("\n")),
                        0,
                    ));
                }
                "rocket" => {
                    let mut content = vec![];
                    if let Some(v) = params.get("maxThrust") {
                        content.push(xml_simple("maxthrust", &val_to_str(v), Some("LBS"), 1));
                    }
                    lines.push(xml_element(
                        "rocket_engine",
                        &[("name", name)],
                        Some(&content.join("\n")),
                        0,
                    ));
                }
                _ => {
                    return Err(format!("Unknown engine type: {}", engine_type));
                }
            }
        }
        "thruster" => {
            let thruster_type = params
                .get("thrusterType")
                .and_then(|v| v.as_str())
                .unwrap_or("propeller");

            match thruster_type {
                "propeller" => {
                    let mut content = vec![];
                    if let Some(v) = params.get("diameter") {
                        content.push(xml_simple("diameter", &val_to_str(v), Some("IN"), 1));
                    }
                    if let Some(v) = params.get("numBlades") {
                        content.push(xml_simple("numblades", &val_to_str(v), None, 1));
                    }
                    if let Some(v) = params.get("gearRatio") {
                        content.push(xml_simple("gearratio", &val_to_str(v), None, 1));
                    }
                    lines.push(xml_element(
                        "propeller",
                        &[("name", name)],
                        Some(&content.join("\n")),
                        0,
                    ));
                }
                "direct" => {
                    lines.push(xml_element("direct", &[("name", name)], None, 0));
                }
                "nozzle" => {
                    lines.push(xml_element("nozzle", &[("name", name)], None, 0));
                }
                _ => {
                    return Err(format!("Unknown thruster type: {}", thruster_type));
                }
            }
        }
        "system" => {
            let mut content = serialize_system_properties(params, 1);
            content.extend(serialize_system_signals(params));
            let body = if content.is_empty() {
                None
            } else {
                Some(content.join("\n"))
            };
            lines.push(xml_element_raw("system", &[("name", name)], body.as_deref(), 0));
        }
        _ => {
            return Err(format!("Unknown sub-file type: {}", file_type));
        }
    }

    Ok(lines.join("\n") + "\n")
}
