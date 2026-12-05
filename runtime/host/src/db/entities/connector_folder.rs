use sea_orm::entity::prelude::*;

/// Zwiim-owned: a folder the user approved for a local connector. See
/// `crate::connectors::store`.
#[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
#[sea_orm(table_name = "connector_folders")]
pub struct Model {
    #[sea_orm(primary_key, auto_increment = false)]
    pub connector_id: String,
    #[sea_orm(primary_key, auto_increment = false)]
    pub name: String,
    pub path: String,
    pub write: bool,
}

#[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
pub enum Relation {}

impl ActiveModelBehavior for ActiveModel {}
