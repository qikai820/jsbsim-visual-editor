use super as ftp;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const FILE_NAME: &str = "px4.params.json";
const LIMIT: usize = 2 * 1024 * 1024;
const MAX_SETS: usize = 64;
const MAX_PARAMETERS: usize = 32767;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    version: u8,
    model: String,
    default_id: Option<String>,
    profiles: Vec<Profile>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Profile {
    id: String,
    name: String,
    source: Source,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    updated_at_ms: Option<u64>,
    parameters: Vec<Parameter>,
}

#[derive(Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Source {
    File,
    Controller,
}

#[derive(Deserialize, PartialEq, Serialize)]
struct Parameter {
    name: String,
    #[serde(rename = "type")]
    kind: u8,
    value: f64,
}

impl Document {
    pub fn empty(model: &str) -> Self {
        Self {
            version: 1,
            model: model.into(),
            default_id: None,
            profiles: Vec::new(),
        }
    }

    pub fn decode(model: &str, content: &str) -> Result<Self, String> {
        if content.len() > LIMIT {
            return Err("模型参数集文件超过 2 MiB".into());
        }
        let document: Self = serde_json::from_str(content)
            .map_err(|error| format!("模型参数集文件无效：{error}"))?;
        document.validate(model)?;
        Ok(document)
    }

    pub fn encode(&self, model: &str) -> Result<String, String> {
        self.validate(model)?;
        let content = serde_json::to_string(self).map_err(|error| error.to_string())?;
        if content.len() > LIMIT {
            return Err("模型参数集文件超过 2 MiB".into());
        }
        Ok(content)
    }

    pub fn record_profile_changes(&mut self, previous: &Self, now_ms: u64) {
        for profile in &mut self.profiles {
            profile.updated_at_ms =
                match previous.profiles.iter().find(|item| item.id == profile.id) {
                    Some(item)
                        if item.name == profile.name
                            && item.source == profile.source
                            && item.parameters == profile.parameters =>
                    {
                        item.updated_at_ms
                    }
                    _ => Some(now_ms),
                };
        }
    }

    fn validate(&self, model: &str) -> Result<(), String> {
        if self.version != 1 || self.model != model || self.profiles.len() > MAX_SETS {
            return Err("参数集版本、模型或候选数量无效".into());
        }
        let mut ids = HashSet::new();
        let mut names = HashSet::new();
        for profile in &self.profiles {
            let name = profile.name.trim();
            if profile.id.is_empty()
                || profile.id.len() > 64
                || !profile
                    .id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
                || !ids.insert(profile.id.as_str())
                || name.is_empty()
                || name != profile.name
                || name.chars().count() > 64
                || name.chars().any(char::is_control)
                || !names.insert(name)
                || profile.parameters.is_empty()
                || profile.parameters.len() > MAX_PARAMETERS
            {
                return Err(format!("参数集名称、标识或参数数量无效：{}", profile.name));
            }
            let mut parameters = HashSet::new();
            for parameter in &profile.parameters {
                if parameter.name.is_empty()
                    || parameter.name.len() > 16
                    || !parameter
                        .name
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
                    || !parameters.insert(parameter.name.as_str())
                    || !parameter.valid_value()
                {
                    return Err(format!("参数值、类型或名称无效：{}", parameter.name));
                }
            }
        }
        match self.default_id.as_deref() {
            Some(id) if ids.contains(id) => Ok(()),
            None if ids.is_empty() => Ok(()),
            _ => Err("默认参数集无效".into()),
        }
    }
}

impl Parameter {
    fn valid_value(&self) -> bool {
        if !self.value.is_finite() {
            return false;
        }
        let (minimum, maximum) = match self.kind {
            1 => (0., 255.),
            2 => (-128., 127.),
            3 => (0., 65535.),
            4 => (-32768., 32767.),
            5 => (0., u32::MAX as f64),
            6 => (i32::MIN as f64, i32::MAX as f64),
            9 => {
                let single = self.value as f32;
                return single.is_finite() && (self.value == 0. || single != 0.);
            }
            _ => return false,
        };
        self.value.fract() == 0. && (minimum..=maximum).contains(&self.value)
    }
}

pub fn path(model: &str) -> String {
    format!("aircraft/{model}/{FILE_NAME}")
}

pub fn model_from_path(path: &str) -> Option<&str> {
    let model = path
        .strip_prefix("aircraft/")?
        .strip_suffix("/px4.params.json")?;
    (!model.is_empty()
        && model != "."
        && model.len() <= 64
        && !model.contains("..")
        && model
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_')))
    .then_some(model)
}

pub fn read(path: &str) -> Result<Option<String>, String> {
    let model = model_from_path(path).ok_or("模型参数集路径无效")?;
    match ftp::read_sd_bytes(path, LIMIT) {
        Ok(bytes) if bytes.len() <= LIMIT => String::from_utf8(bytes)
            .map(Some)
            .map_err(|error| format!("模型参数集文件不是 UTF-8：{error}")),
        Ok(_) => Err("模型参数集文件超过 2 MiB".into()),
        Err(error) => {
            if ftp::sd_directory(&format!("aircraft/{model}"))?
                .iter()
                .any(|file| file.eq_ignore_ascii_case(FILE_NAME))
            {
                Err(format!("无法读取 {path}：{error}"))
            } else {
                Ok(None)
            }
        }
    }
}
