//! UnifiedGatewayAdapter — routes ChatAdapter calls through in-process gateway
//! platform adapters based on the ChannelRef.platform field.

use anyhow::Result;
use async_trait::async_trait;
use openab_core::adapter::{ChannelRef, ChatAdapter, MessageRef};
use openab_gateway::schema::{Content, GatewayReply, ReplyChannel};
use openab_gateway::AppState;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::Mutex;

pub struct UnifiedGatewayAdapter {
    pub gw_state: Arc<AppState>,
    /// Telegram reaction state (message_id -> emoji list) for add/remove_reaction
    pub telegram_reaction_state: Arc<Mutex<HashMap<String, Vec<String>>>>,
}

impl UnifiedGatewayAdapter {
    pub fn new(gw_state: Arc<AppState>) -> Self {
        Self {
            gw_state,
            telegram_reaction_state: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Dispatch a GatewayReply to the correct platform adapter.
    async fn dispatch_reply(&self, reply: &GatewayReply) {
        self.dispatch_reply_with_error(reply, None).await;
    }

    /// Dispatch a reply that may carry the adapter's original `{code, message}`,
    /// relayed only on the ACP path as the prompt response's `error.data`.
    async fn dispatch_reply_with_error(
        &self,
        reply: &GatewayReply,
        error_data: Option<serde_json::Value>,
    ) {
        let client = &self.gw_state.client;
        match reply.platform.as_str() {
            #[cfg(feature = "telegram")]
            "telegram" => {
                if let Some(ref token) = self.gw_state.telegram_bot_token {
                    openab_gateway::adapters::telegram::handle_reply(
                        reply,
                        token,
                        client,
                        &self.gw_state.event_tx,
                        &self.telegram_reaction_state,
                        self.gw_state.telegram_rich_messages,
                    )
                    .await;
                }
            }
            #[cfg(feature = "line")]
            "line" => {
                if let Some(ref access_token) = self.gw_state.line_access_token {
                    openab_gateway::adapters::line::dispatch_line_reply(
                        client,
                        access_token,
                        &self.gw_state.reply_token_cache,
                        reply,
                        openab_gateway::adapters::line::LINE_API_BASE,
                    )
                    .await;
                }
            }
            #[cfg(feature = "feishu")]
            "feishu" => {
                if let Some(ref feishu) = self.gw_state.feishu {
                    openab_gateway::adapters::feishu::handle_reply(
                        reply,
                        feishu,
                        &self.gw_state.event_tx,
                    )
                    .await;
                }
            }
            #[cfg(feature = "googlechat")]
            "googlechat" => {
                if let Some(ref gc) = self.gw_state.google_chat {
                    gc.handle_reply(reply, &self.gw_state.event_tx).await;
                }
            }
            #[cfg(feature = "wecom")]
            "wecom" => {
                if let Some(ref wecom) = self.gw_state.wecom {
                    wecom.handle_reply(reply, &self.gw_state.event_tx).await;
                }
            }
            #[cfg(feature = "lineworks")]
            "lineworks" => {
                if let Some(ref lineworks) = self.gw_state.lineworks {
                    let ok = openab_gateway::adapters::lineworks::dispatch_lineworks_reply(
                        client, lineworks, reply,
                    )
                    .await;
                    if !ok {
                        tracing::error!(
                            channel = %reply.channel.id,
                            command = ?reply.command.as_deref(),
                            "lineworks reply delivery failed — reply lost"
                        );
                    }
                }
            }
            #[cfg(feature = "teams")]
            "teams" => {
                if let Some(ref teams) = self.gw_state.teams {
                    openab_gateway::adapters::teams::handle_reply(
                        reply,
                        teams,
                        &self.gw_state.teams_service_urls,
                    )
                    .await;
                }
            }
            "acp" => {
                if let Some(ref registry) = self.gw_state.acp_reply_registry {
                    openab_gateway::adapters::acp_server::record_turn_end(
                        &self.gw_state.acp_session_operations,
                        reply,
                        error_data.as_ref(),
                    );
                    openab_gateway::adapters::acp_server::publish_runtime_snapshot(
                        &self.gw_state,
                        &reply.channel.id,
                    )
                    .await;
                    if let Some(accepted) =
                        openab_gateway::adapters::acp_server::handle_reply_with_error(
                            reply,
                            registry,
                            error_data,
                        )
                        .await
                    {
                        openab_gateway::adapters::acp_server::observe_runtime_reply(
                            &self.gw_state,
                            reply,
                            accepted,
                        );
                    }
                }
            }
            other => {
                tracing::warn!(
                    platform = other,
                    "unified adapter: unknown platform, cannot route reply"
                );
            }
        }
    }

    /// Build a GatewayReply from ChatAdapter parameters.
    fn build_reply(
        &self,
        channel: &ChannelRef,
        content: &str,
        command: Option<&str>,
        quote_message_id: Option<&str>,
    ) -> GatewayReply {
        GatewayReply {
            schema: "openab.gateway.reply.v1".into(),
            reply_to: channel.origin_event_id.clone().unwrap_or_default(),
            platform: channel.platform.clone(),
            channel: ReplyChannel {
                id: channel.channel_id.clone(),
                thread_id: channel.thread_id.clone(),
            },
            content: Content {
                content_type: "text".into(),
                text: content.into(),
                attachments: vec![],
            },
            command: command.map(|s| s.into()),
            request_id: None,
            quote_message_id: quote_message_id.map(|s| s.into()),
        }
    }
}

#[async_trait]
impl ChatAdapter for UnifiedGatewayAdapter {
    fn platform(&self) -> &'static str {
        "unified"
    }

    fn message_limit(&self) -> usize {
        4096 // conservative limit across platforms
    }

    async fn send_message(&self, channel: &ChannelRef, content: &str) -> Result<MessageRef> {
        self.send_terminal_message(channel, content, None).await
    }

    async fn send_terminal_message(
        &self,
        channel: &ChannelRef,
        content: &str,
        stop_reason: Option<&str>,
    ) -> Result<MessageRef> {
        // Only ACP reads the reason; other platforms get a plain message.
        let command = stop_reason
            .filter(|_| channel.platform == "acp")
            .map(|reason| format!("finish_turn:{reason}"));
        let reply = self.build_reply(channel, content, command.as_deref(), None);
        self.dispatch_reply(&reply).await;
        Ok(MessageRef {
            channel: channel.clone(),
            message_id: format!(
                "unified_{:x}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            ),
        })
    }

    async fn create_thread(
        &self,
        channel: &ChannelRef,
        trigger_msg: &MessageRef,
        title: &str,
    ) -> Result<ChannelRef> {
        let reply = self.build_reply(channel, title, Some("create_topic"), None);
        self.dispatch_reply(&reply).await;
        // Return a thread channel ref with the trigger message as thread_id
        Ok(ChannelRef {
            platform: channel.platform.clone(),
            channel_id: channel.channel_id.clone(),
            thread_id: Some(trigger_msg.message_id.clone()),
            parent_id: Some(channel.channel_id.clone()),
            origin_event_id: channel.origin_event_id.clone(),
        })
    }

    async fn add_reaction(&self, msg: &MessageRef, emoji: &str) -> Result<()> {
        let mut reply = self.build_reply(&msg.channel, emoji, Some("add_reaction"), None);
        // Use the actual platform message_id (not origin_event_id which is a UUID)
        reply.reply_to = msg.message_id.clone();
        self.dispatch_reply(&reply).await;
        Ok(())
    }

    async fn remove_reaction(&self, msg: &MessageRef, emoji: &str) -> Result<()> {
        let mut reply = self.build_reply(&msg.channel, emoji, Some("remove_reaction"), None);
        // Use the actual platform message_id (not origin_event_id which is a UUID)
        reply.reply_to = msg.message_id.clone();
        self.dispatch_reply(&reply).await;
        Ok(())
    }

    async fn forward_agent_update(
        &self,
        channel: &ChannelRef,
        update: serde_json::Value,
    ) -> Result<()> {
        let reply = self.build_reply(channel, &update.to_string(), Some("agent_update"), None);
        self.dispatch_reply(&reply).await;
        Ok(())
    }

    async fn fail_agent_turn(
        &self,
        channel: &ChannelRef,
        partial: &str,
        error: &str,
        error_data: Option<serde_json::Value>,
    ) -> Result<()> {
        let snapshot = self.build_reply(channel, partial, Some("edit_message"), None);
        self.dispatch_reply(&snapshot).await;
        let failure = self.build_reply(channel, error, Some("agent_error"), None);
        self.dispatch_reply_with_error(&failure, error_data).await;
        Ok(())
    }

    fn before_agent_prompt(&self, channel: &ChannelRef) -> Result<()> {
        if let Some(prompts) = &self.gw_state.acp_undelivered_prompts {
            prompts
                .deliver(&channel.channel_id)
                .map_err(|e| anyhow::anyhow!("the client took this prompt back: {e}"))?;
        }
        Ok(())
    }

    fn agent_permission_relay_required(&self, channel: &ChannelRef) -> Result<bool> {
        if channel.platform != "acp" {
            return Ok(false);
        }
        let registry = self
            .gw_state
            .acp_reply_registry
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("ACP permission relay registry is unavailable"))?;
        Ok(openab_gateway::adapters::acp_server::permission_relay_required(
            registry,
            &channel.channel_id,
        ))
    }

    async fn request_agent_permission(
        &self,
        channel: &ChannelRef,
        relay_required: bool,
        params: serde_json::Value,
    ) -> Result<serde_json::Value> {
        if channel.platform == "acp" {
            let registry =
                self.gw_state.acp_reply_registry.as_ref().ok_or_else(|| {
                    anyhow::anyhow!("ACP permission relay registry is unavailable")
                })?;
            return openab_gateway::adapters::acp_server::request_permission(
                registry,
                &self.gw_state.acp_session_operations,
                &channel.channel_id,
                relay_required,
                params,
            )
            .await
            .map_err(anyhow::Error::msg);
        }

        Ok(openab_core::acp::connection::build_permission_response(
            Some(&params),
        ))
    }

    async fn edit_message(&self, msg: &MessageRef, content: &str) -> Result<()> {
        let mut reply = self.build_reply(&msg.channel, content, Some("edit_message"), None);
        // Use the actual platform message_id (e.g. "draft" for streaming, or numeric for edits)
        reply.reply_to = msg.message_id.clone();
        self.dispatch_reply(&reply).await;
        Ok(())
    }

    async fn send_message_with_reply(
        &self,
        channel: &ChannelRef,
        content: &str,
        reply_to_message_id: &str,
    ) -> Result<MessageRef> {
        let reply = self.build_reply(channel, content, None, Some(reply_to_message_id));
        self.dispatch_reply(&reply).await;
        Ok(MessageRef {
            channel: channel.clone(),
            message_id: format!(
                "unified_{:x}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            ),
        })
    }

    fn use_streaming(&self, _other_bot_present: bool) -> bool {
        // Streaming override is resolved once at startup (config `[telegram].streaming`
        // → `TELEGRAM_STREAMING` env → unset). When unset, default to `true` when
        // Telegram Rich Messages are enabled (implies sendRichMessageDraft support),
        // `false` otherwise. This gives Telegram-only deployments streaming out of the
        // box while multi-platform deployments stay safe by default.
        if let Some(streaming) = self.gw_state.telegram_streaming {
            return streaming;
        }
        self.gw_state.telegram_rich_messages
    }

    fn show_streaming_placeholder(&self) -> bool {
        // No placeholder needed — Telegram uses sendRichMessageDraft for streaming preview.
        // The draft mechanism handles the "typing" indicator natively.
        false
    }

    fn renders_native_tables(&self, platform: &str) -> bool {
        // Telegram Rich Messages render markdown tables natively — skip the
        // table→code-block pre-pass so tables display with proper formatting.
        // Only applies to Telegram; other platforms in unified mode keep wrapping.
        platform == "telegram" && self.gw_state.telegram_rich_messages
    }
}

#[cfg(all(test, unix, feature = "acp"))]
mod tests {
    use super::*;
    use openab_core::adapter::{AdapterRouter, MessageContext};
    use openab_gateway::adapters::undelivered_prompts::UndeliveredPrompts;

    /// Speaks just enough ACP to take one prompt, and writes that prompt to `$1`.
    const AGENT: &str = r#"
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  case "$line" in
    *'"initialize"'*) result='{"protocolVersion":1,"agentCapabilities":{}}' ;;
    *'"session/new"'*) result='{"sessionId":"agent-session"}' ;;
    *'"session/prompt"'*) printf '%s\n' "$line" >>"$1"; result='{"stopReason":"max_tokens"}' ;;
    *) continue ;;
  esac
  printf '{"jsonrpc":"2.0","id":%s,"result":%s}\n' "$id" "$result"
done
"#;

    /// The connection that sent the prompt dropped before the agent session was ready, and
    /// nobody has reattached by the time the turn ends.
    #[tokio::test]
    async fn an_admitted_prompt_with_no_client_reaches_the_agent_and_leaves_an_outcome() {
        let dir = tempfile::tempdir().unwrap();
        let (script, received) = (dir.path().join("agent.sh"), dir.path().join("received"));
        std::fs::write(&script, AGENT).unwrap();
        let pool = Arc::new(openab_core::acp::SessionPool::new(
            openab_core::config::AgentConfig {
                command: "sh".into(),
                args: vec![
                    script.display().to_string(),
                    received.display().to_string(),
                ],
                working_dir: dir.path().display().to_string(),
                command_explicit: true,
                ..Default::default()
            },
            1,
            60,
            HashMap::new(),
        ));
        let router = AdapterRouter::new(
            pool,
            openab_core::config::ReactionsConfig {
                enabled: false,
                ..Default::default()
            },
            openab_core::markdown::TableMode::Off,
            60,
            30,
            HashMap::new(),
            dir.path().into(),
        );
        let (event_tx, _events) = tokio::sync::broadcast::channel(1);
        let mut state = AppState::test_default(event_tx);
        state.acp_reply_registry = Some(Default::default());
        let open = || UndeliveredPrompts::open(dir.path().join("undelivered"));
        let prompt_id = "173201f5-7973-4186-ae78-e63c2988d1b9";
        let prompts = open();
        prompts.hold("acp_detached", prompt_id);
        state.acp_undelivered_prompts = Some(Arc::new(prompts));
        let state = Arc::new(state);
        state
            .acp_session_operations
            .accepted("acp_detached", "evt_1");
        let adapter: Arc<dyn ChatAdapter> = Arc::new(UnifiedGatewayAdapter::new(state.clone()));
        let channel = ChannelRef {
            platform: "acp".into(),
            channel_id: "acp_detached".into(),
            thread_id: None,
            parent_id: None,
            origin_event_id: Some("evt_1".into()),
        };

        router
            .handle_message(
                &adapter,
                MessageContext {
                    thread_channel: channel.clone(),
                    sender_json: "{}".into(),
                    prompt: "hello agent".into(),
                    extra_blocks: Vec::new(),
                    trigger_msg: MessageRef {
                        channel,
                        message_id: "evt_1".into(),
                    },
                    other_bot_present: false,
                },
            )
            .await
            .unwrap();

        let prompts = std::fs::read_to_string(received).unwrap_or_default();
        assert_eq!(prompts.matches("hello agent").count(), 1, "{prompts}");
        assert!(
            !open().reclaim("acp_detached", prompt_id),
            "a delivered prompt is not sent again after a restart"
        );
        assert_eq!(
            state.acp_session_operations.snapshot("acp_detached")["lastOutcome"]["result"]
                ["stopReason"],
            "max_tokens"
        );
    }
}
