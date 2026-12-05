use sea_orm::entity::prelude::*;

/// Zwiim-owned: one MCP App shown in a chat. See `crate::connectors::ui`.
#[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
#[sea_orm(table_name = "connector_ui_instances")]
pub struct Model {
    #[sea_orm(primary_key, auto_increment = false)]
    pub id: String,
    pub conversation_id: i32,
    pub connector_id: String,
    pub execution_id: String,
    pub tool_name: String,
    pub title: Option<String>,
    pub resource_uri: String,
    pub html_hash: String,
    #[sea_orm(column_type = "Text")]
    pub input_json: String,
    #[sea_orm(column_type = "Text")]
    pub result_json: String,
    /// The domains the app's page declared (`UiCsp`); `None` before they were kept.
    #[sea_orm(column_type = "Text", nullable)]
    pub csp_json: Option<String>,
    pub created_at: DateTimeUtc,
}

#[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
pub enum Relation {}

impl ActiveModelBehavior for ActiveModel {}
