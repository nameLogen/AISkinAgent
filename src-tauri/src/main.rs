// Prevents additional console window on Windows in release
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::path::PathBuf;
use std::process::Stdio;
use tauri::Emitter;
use tauri_plugin_dialog::DialogExt;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::oneshot;

/// Find project root by walking up from the executable.
/// Looks for a directory that contains both `workspace/` and `src-tauri/`.
fn project_root() -> Result<PathBuf, String> {
    let mut dir = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .parent()
        .ok_or("No parent directory")?
        .to_path_buf();
    for _ in 0..10 {
        if dir.join("workspace").is_dir() && dir.join("src-tauri").is_dir() {
            return Ok(dir);
        }
        if !dir.pop() {
            break;
        }
    }
    // Fallback to current_dir for dev-server / CLI usage
    std::env::current_dir().map_err(|e| e.to_string())
}

/// Resolve a path relative to the project root.
fn resolve_path(path: &str) -> Result<PathBuf, String> {
    let p = std::path::Path::new(path);
    if p.is_absolute() {
        return Ok(p.to_path_buf());
    }
    let root = project_root()?;
    Ok(root.join(p))
}

#[derive(Serialize, Clone)]
struct CliResult {
    exit_code: i32,
    stdout: String,
    stderr: String,
}

/// Select a project directory
#[tauri::command]
async fn select_directory(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = oneshot::channel();
    app.dialog().file().pick_folder(move |folder| {
        let _ = tx.send(folder);
    });
    let folder = rx.await.map_err(|e| e.to_string())?;
    Ok(folder.map(|p| p.to_string()))
}

/// Select a prefab file
#[tauri::command]
async fn select_prefab_file(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .add_filter("Prefab", &["prefab"])
        .pick_file(move |file| {
            let _ = tx.send(file);
        });
    let file = rx.await.map_err(|e| e.to_string())?;
    Ok(file.map(|p| p.to_string()))
}

/// Select a prefab directory
#[tauri::command]
async fn select_prefab_dir(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = oneshot::channel();
    app.dialog().file().pick_folder(move |folder| {
        let _ = tx.send(folder);
    });
    let folder = rx.await.map_err(|e| e.to_string())?;
    Ok(folder.map(|p| p.to_string()))
}

/// Run the CLI tool and stream output
#[tauri::command]
async fn run_cli(
    args: Vec<String>,
    app: tauri::AppHandle,
) -> Result<CliResult, String> {
    // Resolve project root from exe path: exe -> debug -> target -> src-tauri -> root
    let exe_path = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut cwd = exe_path.parent().ok_or("Cannot get exe directory")?;
    for _ in 0..3 {
        cwd = cwd.parent().ok_or("Cannot resolve project root")?;
    }
    let cwd = cwd.to_path_buf();

    // Build command: npx tsx src/cli/index.ts <args...>
    // Use cmd /c on Windows so .cmd files are resolved correctly
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = Command::new("cmd");
        c.arg("/c").arg("npx").arg("tsx").arg("src/cli/index.ts");
        c
    };
    #[cfg(not(target_os = "windows"))]
    let mut cmd = {
        let mut c = Command::new("npx");
        c.arg("tsx").arg("src/cli/index.ts");
        c
    };

    cmd.args(&args)
        .current_dir(&cwd)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn().map_err(|e| format!("Failed to spawn CLI: {e}"))?;

    let stdout = child.stdout.take().ok_or("Failed to capture stdout")?;
    let stderr = child.stderr.take().ok_or("Failed to capture stderr")?;

    let app_stdout = app.clone();
    let stdout_handle = tokio::spawn(async move {
        let reader = BufReader::new(stdout);
        let mut lines = reader.lines();
        let mut output = String::new();
        while let Ok(Some(line)) = lines.next_line().await {
            let _ = app_stdout.emit("cli-output", line.clone());
            output.push_str(&line);
            output.push('\n');
        }
        output
    });

    let app_stderr = app.clone();
    let stderr_handle = tokio::spawn(async move {
        let reader = BufReader::new(stderr);
        let mut lines = reader.lines();
        let mut output = String::new();
        while let Ok(Some(line)) = lines.next_line().await {
            let _ = app_stderr.emit("cli-error", line.clone());
            output.push_str(&line);
            output.push('\n');
        }
        output
    });

    let stdout_str = stdout_handle.await.map_err(|e| e.to_string())?;
    let stderr_str = stderr_handle.await.map_err(|e| e.to_string())?;

    let status = child.wait().await.map_err(|e| e.to_string())?;

    Ok(CliResult {
        exit_code: status.code().unwrap_or(-1),
        stdout: stdout_str,
        stderr: stderr_str,
    })
}

/// Read a file's text content
#[tauri::command]
async fn read_file(path: String) -> Result<String, String> {
    let abs = resolve_path(&path)?;
    tokio::fs::read_to_string(&abs)
        .await
        .map_err(|e| e.to_string())
}

/// Write text content to a file
#[tauri::command]
async fn write_file(path: String, content: String) -> Result<(), String> {
    let abs = resolve_path(&path)?;
    if let Some(parent) = abs.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| e.to_string())?;
    }
    tokio::fs::write(&abs, content)
        .await
        .map_err(|e| e.to_string())
}

/// List files in a directory matching a pattern
#[tauri::command]
async fn list_workspace_tasks() -> Result<Vec<String>, String> {
    let workspace_dir = resolve_path("workspace")?;

    let mut entries = tokio::fs::read_dir(&workspace_dir)
        .await
        .map_err(|e| e.to_string())?;

    let mut dirs = Vec::new();
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        if path.is_dir() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if name.starts_with("task_") {
                    dirs.push(name.to_string());
                }
            }
        }
    }

    dirs.sort();
    Ok(dirs)
}

/// Open a directory in the system file manager
#[tauri::command]
async fn open_directory(path: String) -> Result<(), String> {
    // Convert relative paths to absolute so explorer/shell opens the right folder
    let path = std::path::Path::new(&path);
    let abs_path = if path.is_relative() {
        resolve_path(path.to_str().unwrap_or(""))?
    } else {
        path.to_path_buf()
    };

    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(abs_path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            select_directory,
            select_prefab_file,
            select_prefab_dir,
            run_cli,
            read_file,
            write_file,
            list_workspace_tasks,
            open_directory,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
