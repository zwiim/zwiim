use sea_orm::entity::prelude::*;

/// Zwiim-owned: one account on one connector definition. See
/// `crate::connectors::store`.
#[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
#[sea_orm(table_name = "connectors")]
pub struct Model {
    #[sea_orm(primary_key, auto_increment = false)]
    pub id: String,
    pub definition_id: String,
    pub definition_hash: String,
    pub label: String,
    #[sea_orm(unique)]
    pub slug: String,
    pub status: String,
    pub store: String,
    #[sea_orm(column_type = "Text", nullable)]
    pub revocation_json: Option<String>,
    #[sea_orm(column_type = "Text", nullable)]
    pub last_error: Option<String>,
    pub last_validated_at: Option<DateTimeUtc>,
    pub created_at: DateTimeUtc,
    pub updated_at: DateTimeUtc,
    /// The most its enabled tools may take of an agent's context, about.
    pub tool_budget: i32,
    /// The user's switch: off, agents are shown none of its tools.
    pub enabled: bool,
    /// The authorization server its OAuth tokens belong to.
    pub oauth_issuer: Option<String>,
}

#[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
pub enum Relation {}

impl ActiveModelBehavior for ActiveModel {}
