// Modified from upstream Apache-2.0 source; see NOTICE.
pub mod acp;
pub mod backup;
/// The browser tool group's on/off switch. Unlike `browser` itself this is not
/// desktop-only: the shared zwiim-mcp plumbing reads it in both runtimes.
pub mod browser_tools;
pub mod chat_authoring;
pub mod config_sync;
pub mod conversations;
pub mod custom_agents;
pub mod custom_skills;
pub mod deepseek_settings;
pub mod delegation;
pub mod experts;
pub mod feedback;
pub mod folder_commands;
pub mod folder_links;
pub mod folders;
pub mod logging;
pub mod mcp;
pub mod mcp_service;
pub mod model_provider;
pub mod open_in;
pub mod project_boot;
pub mod question;
pub mod session_info;
pub mod system_settings;
pub mod terminal;
pub mod token_usage;
pub mod turn_window;
pub mod version_control;
pub mod workspace_state;
