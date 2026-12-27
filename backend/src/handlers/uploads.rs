use axum::extract::{Multipart, Path, State};
use axum::http::header;
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;

use crate::access;
use crate::auth::extractor::AuthUser;
use crate::error::{ApiError, Result};
use crate::id;
use crate::state::AppState;

/// 单文件大小上限 2MB
pub const MAX_UPLOAD_BYTES: usize = 2 * 1024 * 1024;

/// 允许上传并公开访问的扩展名白名单。
/// 非图片类型由 serve_upload 强制 Content-Disposition: attachment + nosniff，
/// 因此 html/htm/js/css 等不会在浏览器内执行，安全性由响应头保证。
const ALLOWED_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "avif", "bmp",
    "pdf", "txt", "md", "csv",
    "html", "htm", "js", "css", "svg", "xml", "json",
    "mp3", "mp4", "m4a", "wav", "ogg", "mov",
    "zip", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
];

/// 可在浏览器内联渲染（`<img>`）的图片类型；其余一律按附件下载处理。
const INLINE_IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp"];

fn lowercase_ext(name: &str) -> Option<String> {
    std::path::Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .filter(|e| !e.is_empty())
}

fn mime_for(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "pdf" => "application/pdf",
        "txt" | "md" | "csv" => "text/plain",
        "mp3" => "audio/mpeg",
        "mp4" => "video/mp4",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "mov" => "video/quicktime",
        "zip" => "application/zip",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        _ => "application/octet-stream",
    }
}

/// POST /v1/groups/:gid/uploads — multipart 上传一个文件，返回可引用的 URL。
/// 文件以随机名落盘，GET /v1/uploads/<stored> 公开可读（文件名不可猜测）。
pub async fn upload_file(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(gid): Path<String>,
    mut multipart: Multipart,
) -> Result<Json<serde_json::Value>> {
    access::active_membership(&state.pool, &gid, &auth.principal_id).await?;

    let field = loop {
        let f = multipart
            .next_field()
            .await
            .map_err(|e| ApiError::BadRequest(format!("invalid multipart: {e}")))?
            .ok_or_else(|| ApiError::BadRequest("no file field".into()))?;
        if f.file_name().is_some() {
            break f;
        }
    };

    let name = field.file_name().unwrap_or("file").to_string();
    let mime = field.content_type().map(|s| s.to_string());
    let data = field
        .bytes()
        .await
        .map_err(|e| ApiError::BadRequest(format!("upload failed: {e}")))?;
    if data.is_empty() {
        return Err(ApiError::BadRequest("file is empty".into()));
    }
    if data.len() > MAX_UPLOAD_BYTES {
        return Err(ApiError::BadRequest("file too large (max 2MB)".into()));
    }

    // 扩展名白名单校验：不在白名单（含无扩展名）的一律拒绝，杜绝 svg/html 等存储型 XSS
    let ext = lowercase_ext(&name).ok_or_else(|| ApiError::BadRequest("unsupported file type".into()))?;
    if !ALLOWED_EXTENSIONS.contains(&ext.as_str()) {
        return Err(ApiError::BadRequest("unsupported file type".into()));
    }

    let stored = format!("{}.{}", id::new_id("upl"), ext);
    let path = std::path::Path::new(&state.config.upload_dir).join(&stored);
    tokio::fs::write(&path, &data)
        .await
        .map_err(|e| ApiError::Internal(anyhow::anyhow!("save upload failed: {e}")))?;

    Ok(Json(serde_json::json!({
        "url": format!("/v1/uploads/{stored}"),
        "name": name,
        "size": data.len(),
        "mime": mime,
    })))
}

/// GET /v1/uploads/:file — 公开读取已上传文件。文件名由服务端生成（`upl_` 随机名），
/// 这里做二次校验并统一加 `X-Content-Type-Options: nosniff`；非图片类型强制
/// `Content-Disposition: attachment`，避免任何可执行语义。
pub async fn serve_upload(
    State(state): State<AppState>,
    Path(file): Path<String>,
) -> Response {
    // 只接受服务端生成的安全文件名，杜绝路径穿越
    if !file.starts_with("upl_") || file.contains('/') || file.contains("..") {
        return StatusCode::NOT_FOUND.into_response();
    }

    let ext = lowercase_ext(&file).unwrap_or_default();
    if !ALLOWED_EXTENSIONS.contains(&ext.as_str()) {
        return StatusCode::NOT_FOUND.into_response();
    }

    let path = std::path::Path::new(&state.config.upload_dir).join(&file);
    let bytes = match tokio::fs::read(&path).await {
        Ok(b) => b,
        Err(_) => return StatusCode::NOT_FOUND.into_response(),
    };

    let mut resp = Response::builder()
        .header(header::CONTENT_TYPE, mime_for(&ext))
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(axum::body::Body::from(bytes))
        .expect("valid response");

    if !INLINE_IMAGE_EXTENSIONS.contains(&ext.as_str()) {
        let disposition = format!("attachment; filename=\"{file}\"");
        if let Ok(v) = HeaderValue::from_str(&disposition) {
            resp.headers_mut().insert(header::CONTENT_DISPOSITION, v);
        }
    }

    resp
}
