// Modified from upstream Apache-2.0 source; see NOTICE.
//! Zwiim-owned: which agent session already holds which session-instructions
//! block, so a resumed agent session is not sent the block again.
//!
//! `instructions_delivered` is `<block digest> <agent session id>`. NULL
//! means no block is known to be in the session, which is every row before
//! this migration and every row whose agent compacted since.

use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(Conversation::Table)
                    .add_column(
                        ColumnDef::new(Conversation::InstructionsDelivered)
                            .text()
                            .null(),
                    )
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(Conversation::Table)
                    .drop_column(Conversation::InstructionsDelivered)
                    .to_owned(),
            )
            .await
    }
}

#[derive(DeriveIden)]
enum Conversation {
    Table,
    InstructionsDelivered,
}

#[cfg(test)]
mod tests {
    use super::*;
    use sea_orm_migration::sea_orm::{ConnectionTrait, Database, DbBackend, Statement};

    async fn columns(conn: &sea_orm_migration::sea_orm::DatabaseConnection) -> Vec<String> {
        conn.query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT name FROM pragma_table_info('conversation')".to_owned(),
        ))
        .await
        .expect("table info")
        .iter()
        .map(|r| r.try_get::<String>("", "name").expect("name"))
        .collect()
    }

    /// `up` adds a nullable `instructions_delivered` that existing rows read
    /// as NULL; `down` drops it again.
    #[tokio::test]
    async fn instructions_delivered_column_is_nullable_and_down_drops_it() {
        let conn = Database::connect("sqlite::memory:")
            .await
            .expect("open in-memory sqlite");
        conn.execute_unprepared(
            "CREATE TABLE conversation (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT)",
        )
        .await
        .expect("create stub table");
        conn.execute_unprepared("INSERT INTO conversation (title) VALUES ('x')")
            .await
            .expect("insert row");

        let manager = SchemaManager::new(&conn);
        Migration.up(&manager).await.expect("run migration up");
        let rows = conn
            .query_all(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT instructions_delivered FROM conversation".to_owned(),
            ))
            .await
            .expect("query rows");
        assert_eq!(rows.len(), 1);
        let saved: Option<String> = rows[0]
            .try_get("", "instructions_delivered")
            .expect("instructions_delivered col");
        assert!(saved.is_none(), "existing rows hold no known block");

        Migration.down(&manager).await.expect("run migration down");
        assert!(!columns(&conn)
            .await
            .contains(&"instructions_delivered".to_string()));
        assert!(columns(&conn).await.contains(&"title".to_string()));
    }
}
