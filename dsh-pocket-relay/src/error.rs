//! 服务端统一强类型错误定义与 HTTP JSON 错误响应映射。
//!
//! 绝不向客户端泄露内部堆栈、底层 I/O 或敏感凭据，统一返回结构化 `{ "error": { "code", "message" } }`。
//!
//! @author kongweiguang

use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Serialize;
use thiserror::Error;

/// `dsh-pocket-relay` 全链路业务与运行期错误枚举。
#[derive(Debug, Error)]
pub enum ServerError {
    /// 启动配置、CLI 参数或 TOML 文件非法。
    #[error("配置错误：{0}")]
    Config(String),

    /// 请求参数不满足领域不变量或格式约束。
    #[error("参数无效（{field}）：{reason}")]
    InvalidInput { field: &'static str, reason: String },

    /// 请求的资源或中继路径不存在。
    #[error("资源不存在：{0}")]
    NotFound(String),

    /// 内置 Iroh Relay 启动或关闭故障。
    #[error("中继服务错误：{0}")]
    Relay(String),

    /// HTTP 监听或内部运行期故障。
    #[error("服务内部错误：{0}")]
    Internal(String),
}

impl ServerError {
    /// 快捷构造字段级参数校验错误。
    pub fn invalid_input(field: &'static str, reason: impl Into<String>) -> Self {
        Self::InvalidInput {
            field,
            reason: reason.into(),
        }
    }

    /// 映射为稳定的 HTTP 状态码与面向客户端的错误码标识。
    pub fn status_and_code(&self) -> (StatusCode, &'static str) {
        match self {
            Self::Config(_) => (StatusCode::INTERNAL_SERVER_ERROR, "config_error"),
            Self::InvalidInput { .. } => (StatusCode::BAD_REQUEST, "invalid_input"),
            Self::NotFound(_) => (StatusCode::NOT_FOUND, "not_found"),
            Self::Relay(_) => (StatusCode::INTERNAL_SERVER_ERROR, "relay_error"),
            Self::Internal(_) => (StatusCode::INTERNAL_SERVER_ERROR, "internal_error"),
        }
    }

    /// 生成可安全返回给外部调用方的错误描述，对 5xx 错误脱敏隐藏内部堆栈与底层 I/O 详情。
    pub fn public_message(&self) -> String {
        match self {
            Self::InvalidInput { .. } | Self::NotFound(_) => self.to_string(),
            Self::Config(_) | Self::Relay(_) | Self::Internal(_) => {
                "服务端内部错误，请稍后重试或检查服务日志".to_owned()
            }
        }
    }
}

#[derive(Serialize)]
struct ErrorEnvelope {
    error: ErrorBody,
}

#[derive(Serialize)]
struct ErrorBody {
    code: &'static str,
    message: String,
}

impl IntoResponse for ServerError {
    /// 将 `ServerError` 转换为标准 JSON HTTP 响应。
    fn into_response(self) -> Response {
        let (status, code) = self.status_and_code();
        if status.is_server_error() {
            tracing::error!(error = %self, code, "处理 HTTP 请求发生内部错误");
        }
        let body = ErrorEnvelope {
            error: ErrorBody {
                code,
                message: self.public_message(),
            },
        };
        (status, Json(body)).into_response()
    }
}
