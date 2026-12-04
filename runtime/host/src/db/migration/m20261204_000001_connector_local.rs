//! Zwiim-owned: what a local (stdio) connector keeps on this Host (connector
//! stdio design §6.4, §6.5). The folders the user approved for it, the hosts
//! its server tried to reach and was refused, and the lock of what was
//! installed. None of it is part of the definition, so a shared definition
//! carries no one's paths and approving one changes no hash.

use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .create_table(
                Table::create()
                    .table(ConnectorFolders::Table)
                    .col(
                        ColumnDef::new(ConnectorFolders::ConnectorId)
                            .string()
                            .not_null(),
                    )
                    // The slot's name in the definition.
                    .col(ColumnDef::new(ConnectorFolders::Name).string().not_null())
                    // Absolute and canonical when it was approved.
                    .col(ColumnDef::new(ConnectorFolders::Path).string().not_null())
                    .col(ColumnDef::new(ConnectorFolders::Write).boolean().not_null())
                    .primary_key(
                        Index::create()
                            .col(ConnectorFolders::ConnectorId)
                            .col(ConnectorFolders::Name),
                    )
                    .foreign_key(
                        ForeignKey::create()
                            .name("fk_connector_folders_connector_id")
                            .from(ConnectorFolders::Table, ConnectorFolders::ConnectorId)
                            .to(Connectors::Table, Connectors::Id)
                            .on_delete(ForeignKeyAction::Cascade),
                    )
                    .to_owned(),
            )
            .await?;
        manager
            .create_table(
                Table::create()
                    .table(ConnectorBlockedHosts::Table)
                    .col(
                        ColumnDef::new(ConnectorBlockedHosts::ConnectorId)
                            .string()
                            .not_null(),
                    )
                    // `scheme://host:port`, as the proxy refused it.
                    .col(
                        ColumnDef::new(ConnectorBlockedHosts::Origin)
                            .string()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(ConnectorBlockedHosts::Count)
                            .integer()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(ConnectorBlockedHosts::LastAt)
                            .timestamp_with_time_zone()
                            .not_null(),
                    )
                    .primary_key(
                        Index::create()
                            .col(ConnectorBlockedHosts::ConnectorId)
                            .col(ConnectorBlockedHosts::Origin),
                    )
                    .foreign_key(
                        ForeignKey::create()
                            .name("fk_connector_blocked_hosts_connector_id")
                            .from(
                                ConnectorBlockedHosts::Table,
                                ConnectorBlockedHosts::ConnectorId,
                            )
                            .to(Connectors::Table, Connectors::Id)
                            .on_delete(ForeignKeyAction::Cascade),
                    )
                    .to_owned(),
            )
            .await?;
        manager
            .create_table(
                Table::create()
                    .table(ConnectorInstalls::Table)
                    .col(
                        ColumnDef::new(ConnectorInstalls::ConnectorId)
                            .string()
                            .not_null()
                            .primary_key(),
                    )
                    // The package manager's lockfile for the whole tree.
                    .col(
                        ColumnDef::new(ConnectorInstalls::LockText)
                            .text()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(ConnectorInstalls::LockSha256)
                            .string()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(ConnectorInstalls::InstalledAt)
                            .timestamp_with_time_zone()
                            .not_null(),
                    )
                    .foreign_key(
                        ForeignKey::create()
                            .name("fk_connector_installs_connector_id")
                            .from(ConnectorInstalls::Table, ConnectorInstalls::ConnectorId)
                            .to(Connectors::Table, Connectors::Id)
                            .on_delete(ForeignKeyAction::Cascade),
                    )
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .drop_table(Table::drop().table(ConnectorInstalls::Table).to_owned())
            .await?;
        manager
            .drop_table(Table::drop().table(ConnectorBlockedHosts::Table).to_owned())
            .await?;
        manager
            .drop_table(Table::drop().table(ConnectorFolders::Table).to_owned())
            .await
    }
}

#[derive(DeriveIden)]
enum ConnectorFolders {
    Table,
    ConnectorId,
    Name,
    Path,
    Write,
}

#[derive(DeriveIden)]
enum ConnectorBlockedHosts {
    Table,
    ConnectorId,
    Origin,
    Count,
    LastAt,
}

#[derive(DeriveIden)]
enum ConnectorInstalls {
    Table,
    ConnectorId,
    LockText,
    LockSha256,
    InstalledAt,
}

#[derive(DeriveIden)]
enum Connectors {
    Table,
    Id,
}

#[cfg(test)]
mod tests {
    use super::*;
    use sea_orm_migration::sea_orm::{ConnectionTrait, Database};

    #[tokio::test]
    async fn the_tables_exist_and_follow_their_connector() {
        let conn = Database::connect("sqlite::memory:")
            .await
            .expect("open in-memory sqlite");
        conn.execute_unprepared(
            "PRAGMA foreign_keys=ON; CREATE TABLE connectors (id TEXT PRIMARY KEY)",
        )
        .await
        .unwrap();
        let manager = SchemaManager::new(&conn);
        Migration.up(&manager).await.expect("run migration up");
        conn.execute_unprepared("INSERT INTO connectors (id) VALUES ('c1')")
            .await
            .unwrap();
        conn.execute_unprepared(
            "INSERT INTO connector_folders (connector_id, name, path, \"write\") \
             VALUES ('c1', 'notes', '/tmp/notes', 1)",
        )
        .await
        .unwrap();
        // A folder slot is named once per connector, and belongs to a connector.
        assert!(conn
            .execute_unprepared(
                "INSERT INTO connector_folders (connector_id, name, path, \"write\") \
                 VALUES ('c1', 'notes', '/tmp/other', 0)"
            )
            .await
            .is_err());
        assert!(conn
            .execute_unprepared(
                "INSERT INTO connector_folders (connector_id, name, path, \"write\") \
                 VALUES ('c2', 'notes', '/tmp/notes', 1)"
            )
            .await
            .is_err());

        Migration.down(&manager).await.expect("run migration down");
        for table in [
            "connector_folders",
            "connector_blocked_hosts",
            "connector_installs",
        ] {
            assert!(!manager.has_table(table).await.unwrap(), "{table}");
        }
    }
}
