fn main() {
    // 图标更新时重新生成 Windows EXE 资源和各平台原生图标。
    println!("cargo:rerun-if-changed=icons");
    println!("cargo:rerun-if-env-changed=VITE_APP_BASE_API");
    tauri_build::build()
}
