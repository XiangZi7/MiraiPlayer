mod app;
#[cfg(windows)]
mod credential_vault;
mod desktop;
mod netease_mv;
mod playback_credential;
mod storage;
mod tuneweave;
mod tuneweave_catalog;
mod updater;

pub use app::run;
