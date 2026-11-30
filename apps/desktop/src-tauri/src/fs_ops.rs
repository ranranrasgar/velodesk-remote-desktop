use remote_core::{DriveVolumeInfo, FsEntryInfo};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize)]
pub struct LocalFsListResult {
    pub current_path: String,
    pub parent_path: Option<String>,
    pub entries: Vec<FsEntryInfo>,
    pub drives: Vec<DriveVolumeInfo>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SavedFileInfo {
    pub saved_path: String,
    pub sha256: String,
}

pub fn default_browse_dir() -> PathBuf {
    dirs::home_dir()
        .or_else(dirs::desktop_dir)
        .unwrap_or_else(|| PathBuf::from("."))
}

pub fn sanitize_name(name: &str) -> &str {
    Path::new(name)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty() && *s != "." && *s != "..")
        .unwrap_or("file.bin")
}

pub fn list_volumes() -> Vec<DriveVolumeInfo> {
    #[cfg(target_os = "windows")]
    {
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetLogicalDrives};

        let mut drives = Vec::new();
        let mask = unsafe { GetLogicalDrives() };
        for i in 0..26u8 {
            if (mask & (1 << i)) == 0 {
                continue;
            }
            let letter = char::from(b'A' + i);
            let root = format!("{letter}:\\");
            let wide: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
            let mut free_bytes = 0u64;
            let mut total_bytes = 0u64;
            let ok = unsafe {
                GetDiskFreeSpaceExW(
                    PCWSTR::from_raw(wide.as_ptr()),
                    Some(&mut free_bytes),
                    Some(&mut total_bytes),
                    None,
                )
                .is_ok()
            };
            if ok && total_bytes > 0 {
                drives.push(DriveVolumeInfo {
                    name: format!("Local Disk ({letter}:)"),
                    root_path: root,
                    free_bytes,
                    total_bytes,
                });
            }
        }
        drives
    }
    #[cfg(not(target_os = "windows"))]
    {
        let mut drives = vec![DriveVolumeInfo {
            name: "Root (/)".to_string(),
            root_path: "/".to_string(),
            free_bytes: 0,
            total_bytes: 0,
        }];
        if let Ok(entries) = fs::read_dir("/Volumes") {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    drives.push(DriveVolumeInfo {
                        name: entry.file_name().to_string_lossy().to_string(),
                        root_path: p.to_string_lossy().to_string(),
                        free_bytes: 0,
                        total_bytes: 0,
                    });
                }
            }
        }
        drives
    }
}

pub fn list_directory(path: Option<&str>) -> LocalFsListResult {
    let drives = list_volumes();
    let target = match path.map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => PathBuf::from(p),
        None => default_browse_dir(),
    };

    let resolved = target.canonicalize().unwrap_or(target.clone());
    // Strip Windows UNC verbatim prefix `\\?\` for clean user-facing paths.
    let display_path = strip_windows_verbatim(&resolved);
    let parent_path = Path::new(&display_path)
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .filter(|s| !s.is_empty());

    let read = match fs::read_dir(&resolved) {
        Ok(rd) => rd,
        Err(e) => {
            return LocalFsListResult {
                current_path: display_path,
                parent_path,
                entries: Vec::new(),
                drives,
                error: Some(e.to_string()),
            };
        }
    };

    let mut entries = Vec::new();
    for item in read.flatten() {
        let name = item.file_name().to_string_lossy().to_string();
        let meta = match item.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let is_dir = meta.is_dir();
        let size = if is_dir { 0 } else { meta.len() };
        let modified_unix = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let item_path = strip_windows_verbatim(&item.path());
        entries.push(FsEntryInfo {
            name,
            path: item_path,
            is_dir,
            size,
            modified_unix,
        });
    }

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    LocalFsListResult {
        current_path: display_path,
        parent_path,
        entries,
        drives,
        error: None,
    }
}

fn strip_windows_verbatim(path: &Path) -> String {
    let s = path.to_string_lossy().to_string();
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
}

pub fn create_folder(parent_dir: &str, folder_name: &str) -> Result<String, String> {
    let safe = sanitize_name(folder_name);
    if safe == "file.bin" && folder_name.trim() != "file.bin" {
        return Err("Nama folder tidak valid".to_string());
    }
    let target = Path::new(parent_dir).join(safe);
    fs::create_dir_all(&target).map_err(|e| e.to_string())?;
    Ok(target.to_string_lossy().to_string())
}

pub fn delete_path(path: &str) -> Result<(), String> {
    let p = Path::new(path);
    if !p.exists() {
        return Err("Path tidak ditemukan".to_string());
    }
    if p.parent().is_none() {
        return Err("Tidak diizinkan menghapus root drive".to_string());
    }
    if p.is_dir() {
        fs::remove_dir_all(p).map_err(|e| e.to_string())
    } else {
        fs::remove_file(p).map_err(|e| e.to_string())
    }
}

pub fn read_file_for_transfer(path: &str, max_mb: u64) -> Result<(String, Vec<u8>, String), String> {
    let p = Path::new(path);
    let meta = fs::metadata(p).map_err(|e| e.to_string())?;
    if meta.is_dir() {
        return Err("Transfer langsung folder belum didukung; pilih file.".to_string());
    }
    let limit = max_mb.max(1) * 1024 * 1024;
    if meta.len() > limit {
        return Err(format!("Ukuran file melebihi batas {max_mb} MB"));
    }
    let bytes = fs::read(p).map_err(|e| e.to_string())?;
    let name = sanitize_name(
        p.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("transfer.bin"),
    )
    .to_string();
    let sha256 = hex::encode(Sha256::digest(&bytes));
    Ok((name, bytes, sha256))
}

pub fn save_file_to_dir(
    dest_dir: &Path,
    file_name: &str,
    bytes: &[u8],
    overwrite: bool,
) -> Result<SavedFileInfo, String> {
    let safe_name = sanitize_name(file_name);
    fs::create_dir_all(dest_dir).map_err(|e| e.to_string())?;

    let mut dest = dest_dir.join(safe_name);
    if dest.exists() && !overwrite {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        dest = dest_dir.join(format!("{ts}-{safe_name}"));
    }

    fs::write(&dest, bytes).map_err(|e| e.to_string())?;
    let sha256 = hex::encode(Sha256::digest(bytes));
    Ok(SavedFileInfo {
        saved_path: strip_windows_verbatim(&dest),
        sha256,
    })
}

pub fn open_local_path(path: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", path])
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = path;
        Ok(())
    }
}

pub fn reveal_local_path(path: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let p = Path::new(path);
        if p.exists() {
            std::process::Command::new("explorer.exe")
                .arg(format!("/select,{path}"))
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-R", path])
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = path;
        Ok(())
    }
}

pub fn lock_workstation() {
    #[cfg(target_os = "windows")]
    unsafe {
        let _ = windows::Win32::System::Shutdown::LockWorkStation();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("pmset")
            .arg("displaysleepnow")
            .spawn();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_and_save_local_temp_dir() {
        let temp = std::env::temp_dir().join(format!(
            "velodesk-fs-test-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&temp).unwrap();

        let saved = save_file_to_dir(&temp, "../../evil/demo.txt", b"hello-velodesk", false).unwrap();
        assert!(saved.saved_path.ends_with("demo.txt"));
        assert_eq!(saved.sha256.len(), 64);

        let listed = list_directory(Some(temp.to_str().unwrap()));
        assert!(listed.error.is_none());
        assert_eq!(listed.entries.len(), 1);
        assert_eq!(listed.entries[0].name, "demo.txt");

        let (name, bytes, _) = read_file_for_transfer(&saved.saved_path, 10).unwrap();
        assert_eq!(name, "demo.txt");
        assert_eq!(bytes, b"hello-velodesk");

        let _ = fs::remove_dir_all(&temp);
    }
}
