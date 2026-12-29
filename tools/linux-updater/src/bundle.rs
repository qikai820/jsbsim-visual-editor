//! ZIP member names are content digests, never paths to extract.
use crate::{emit, hash, hash_file, Result, ENTRY};
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::{BTreeMap, HashMap},
    fs::{self, File, Permissions},
    io::{self, Read, Write},
    os::unix::fs::{symlink, PermissionsExt},
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
};
use zip::ZipArchive;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Entry {
    Dir {
        mode: u32,
    },
    File {
        mode: u32,
        size: u64,
        sha256: String,
    },
    Link {
        target: String,
    },
}
type Tree = BTreeMap<String, Entry>;
const MAX_TREE: u64 = 16 << 20;
const MAX_CONTENT: u64 = 4 << 30;

fn tree(data: &[u8], expected: &str) -> Result<Tree> {
    if hash(data) != expected {
        return Err("文件清单摘要不匹配".into());
    }
    let list: Tree = serde_json::from_slice(data)?;
    let mut total = 0u64;
    for (name, entry) in &list {
        let path = Path::new(name);
        if name.is_empty()
            || name.contains('\0')
            || name.split('/').any(|s| matches!(s, "" | "." | ".."))
        {
            return Err("非法文件路径".into());
        }
        let parent = path.parent().unwrap();
        if !parent.as_os_str().is_empty()
            && !matches!(list.get(parent.to_str().unwrap()), Some(Entry::Dir { .. }))
        {
            return Err("目录未声明或经过符号链接".into());
        }
        match entry {
            Entry::Link { target } => {
                let mut depth = parent.components().count();
                for part in Path::new(target).components() {
                    match part {
                        Component::ParentDir if depth > 0 => depth -= 1,
                        Component::Normal(_) => depth += 1,
                        Component::CurDir => (),
                        _ => return Err("链接越界".into()),
                    }
                }
            }
            Entry::File { size, sha256, .. } => {
                total = total.checked_add(*size).ok_or("文件过大")?;
                if total > MAX_CONTENT
                    || sha256.len() != 64
                    || !sha256.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    return Err("无效的文件摘要或大小".into());
                }
            }
            _ => (),
        }
    }
    if !matches!(list.get(ENTRY),Some(Entry::File{mode,..}) if mode&0o100!=0) {
        return Err("缺少可执行的客户端".into());
    }
    Ok(list)
}

fn index(dir: &Path, files: &mut HashMap<String, PathBuf>) -> Result<()> {
    for item in fs::read_dir(dir)? {
        let item = item?;
        let ty = item.file_type()?;
        if ty.is_dir() {
            index(&item.path(), files)?
        } else if ty.is_file() {
            files.insert(hash_file(&item.path())?, item.path());
        }
    }
    Ok(())
}

fn bounded(mut src: impl Read, mut dest: impl Write, limit: u64) -> Result<()> {
    if io::copy(&mut src.by_ref().take(limit + 1), &mut dest)? > limit {
        return Err("解压数据超出清单".into());
    }
    Ok(())
}

fn patch(zip: &mut ZipArchive<File>, sha: &str, base: &Path, out: &File, size: u64) -> Result<()> {
    let mut diff = tempfile::tempfile()?;
    bounded(zip.by_name(sha)?, &mut diff, 128 << 20)?;
    use std::io::Seek;
    diff.rewind()?;
    let mut child = Command::new("/usr/bin/zstd")
        .args(["-q", "--long=28", "-d", "-c"])
        .arg(format!("--patch-from={}", base.display()))
        .stdin(diff)
        .stdout(Stdio::piped())
        .spawn()?;
    let result = bounded(child.stdout.take().unwrap(), out, size);
    if !child.wait()?.success() {
        return Err("差分还原失败".into());
    }
    result
}

fn check_file(path: &Path, entry: &Entry) -> Result<()> {
    let meta = path.symlink_metadata()?;
    let ok = match entry {
        Entry::File { mode, size, sha256 } => {
            meta.is_file()
                && meta.len() == *size
                && meta.permissions().mode() & 0o7777 == *mode
                && hash_file(path)? == *sha256
        }
        Entry::Dir { mode } => meta.is_dir() && meta.permissions().mode() & 0o7777 == *mode,
        Entry::Link { target } => meta.is_symlink() && path.read_link()? == Path::new(target),
    };
    if !ok {
        return Err(format!("文件校验失败 {}", path.display()).into());
    }
    Ok(())
}

pub fn verify(root: &Path, data: &[u8], expected: &str) -> Result<()> {
    let root = root.canonicalize()?;
    let list = tree(data, expected)?;
    fn walk(dir: &Path) -> io::Result<usize> {
        let mut n = 0;
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            n += 1;
            if entry.file_type()?.is_dir() {
                n += walk(&entry.path())?
            }
        }
        Ok(n)
    }
    if walk(&root)? != list.len() {
        return Err("目录条目数不符".into());
    }
    for (rel, e) in list {
        let path = root.join(rel);
        check_file(&path, &e)?;
        if matches!(e, Entry::Link { .. }) && !path.canonicalize()?.starts_with(&root) {
            return Err("符号链接越界".into());
        }
    }
    Ok(())
}

pub fn rebuild(bundle: &Path, base: Option<&Path>, root: &Path, expected: &str) -> Result<Vec<u8>> {
    let mut zip = ZipArchive::new(File::open(bundle)?)?;
    let mut data = Vec::new();
    bounded(zip.by_name("tree.json")?, &mut data, MAX_TREE)?;
    let list = tree(&data, expected)?;
    let mut raw = Vec::new();
    bounded(zip.by_name("patches.json")?, &mut raw, MAX_TREE)?;
    let patches: HashMap<String, String> = serde_json::from_slice(&raw)?;
    let mut files = HashMap::new();
    if let Some(base) = base {
        index(base, &mut files)?;
    }
    for (i, (rel, entry)) in list.iter().enumerate() {
        if i % 200 == 0 {
            emit(json!({"phase":"merge","done":i,"total":list.len()}))
        }
        let path = root.join(rel);
        match entry {
            Entry::Dir { .. } => fs::create_dir(&path)?,
            Entry::Link { .. } => continue,
            Entry::File { mode, size, sha256 } => {
                let out = File::create_new(&path)?;
                if let Some(src) = files.get(sha256) {
                    bounded(File::open(src)?, &out, *size)?;
                } else if let Some(old) = patches.get(sha256) {
                    patch(
                        &mut zip,
                        sha256,
                        files.get(old).ok_or("缺少差分基准")?,
                        &out,
                        *size,
                    )?;
                } else {
                    bounded(zip.by_name(sha256)?, &out, *size)?;
                }
                out.set_permissions(Permissions::from_mode(*mode & 0o777))?;
                out.sync_all()?;
                files.insert(sha256.clone(), path);
            }
        }
    }
    // Links are installed only after all writes. Directories can now become read-only.
    for (rel, e) in &list {
        if let Entry::Link { target } = e {
            symlink(target, root.join(rel))?
        }
    }
    for (rel, e) in list.iter().rev() {
        if let Entry::Dir { mode } = e {
            let dir = File::open(root.join(rel))?;
            dir.set_permissions(Permissions::from_mode(*mode & 0o777))?;
            dir.sync_all()?;
        }
    }
    File::open(root)?.sync_all()?;
    emit(json!({"phase":"verify"}));
    verify(root, &data, expected)?;
    Ok(data)
}
