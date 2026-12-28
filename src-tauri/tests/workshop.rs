// Exercise the native publication checks with a temporary model library.
#![allow(dead_code)]
#[path = "../src/disabled_xml.rs"]
mod disabled_xml;
#[path = "../src/expression_xml.rs"]
mod expression_xml;
#[path = "../src/remote_model.rs"]
mod remote_model;
#[path = "../src/xml_diagnostics.rs"]
mod xml_diagnostics;
#[path = "../src/xml_generator.rs"]
mod xml_generator;
#[path = "../src/xml_parser.rs"]
mod xml_parser;
mod model_versions {
    pub static MODEL_WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());
}
mod local_sim {
    pub fn workshop_library() -> Option<std::path::PathBuf> {
        None
    }
}
#[path = "../src/workshop.rs"]
mod workshop;
