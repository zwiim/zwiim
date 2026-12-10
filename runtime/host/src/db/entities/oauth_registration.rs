use sea_orm::entity::prelude::*;

/// Zwiim-owned: the OAuth client Zwiim uses with one authorization server.
/// See `crate::connectors::oauth::registration`.
#[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
#[sea_orm(table_name = "oauth_registrations")]
pub struct Model {
    #[sea_orm(primary_key, auto_increment = false)]
    pub issuer: String,
    #[sea_orm(primary_key, auto_increment = false)]
    pub redirect_kind: String,
    pub client_id: String,
    pub registration: String,
    pub redirect_uri: String,
    pub secret_ref: Option<String>,
    pub token_endpoint_auth_method: Option<String>,
    pub created_at: DateTimeUtc,
}

#[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
pub enum Relation {}

impl ActiveModelBehavior for ActiveModel {}
