//! The OAuth client Zwiim uses with each authorization server
//! (`oauth_registration`). Shared by every connector on that issuer; tokens
//! never are. A client secret is not here, only the keychain name it is
//! kept under.

use chrono::Utc;
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DatabaseConnection, EntityTrait, QueryFilter,
    Set, TransactionTrait,
};
use serde::{Deserialize, Serialize};

use crate::connectors::store::StoreError;
use crate::db::entities::oauth_registration;

/// The only redirect kind so far: a loopback address with a path.
const LOOPBACK: &str = "loopback";

/// How the client came to be.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RegistrationKind {
    PreRegistered,
    Cimd,
    Dcr,
    Manual,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Registration {
    pub issuer: String,
    pub client_id: String,
    pub kind: RegistrationKind,
    /// The exact redirect it was registered with or used.
    pub redirect_uri: String,
    /// The keychain name of the client's secret, if it has one.
    pub secret_ref: Option<String>,
    /// The `token_endpoint_auth_method` the server registered it with, if
    /// it named one.
    pub auth_method: Option<String>,
}

/// The client registered for `issuer`, if any.
pub async fn registration(
    conn: &DatabaseConnection,
    issuer: &str,
) -> Result<Option<Registration>, StoreError> {
    oauth_registration::Entity::find_by_id((issuer.to_string(), LOOPBACK.to_string()))
        .one(conn)
        .await?
        .map(|row| {
            let kind = serde_json::from_value(serde_json::Value::String(row.registration.clone()))
                .map_err(|_| StoreError::Corrupt(format!("registration {:?}", row.registration)))?;
            Ok(Registration {
                issuer: row.issuer,
                client_id: row.client_id,
                kind,
                redirect_uri: row.redirect_uri,
                secret_ref: row.secret_ref,
                auth_method: row.token_endpoint_auth_method,
            })
        })
        .transpose()
}

/// Records `registration`, replacing the issuer's earlier one.
pub async fn save_registration(
    conn: &DatabaseConnection,
    registration: &Registration,
) -> Result<(), StoreError> {
    let kind = match serde_json::to_value(registration.kind) {
        Ok(serde_json::Value::String(kind)) => kind,
        _ => return Err(StoreError::Corrupt("registration kind".into())),
    };
    let txn = conn.begin().await?;
    forget(&txn, &registration.issuer).await?;
    oauth_registration::ActiveModel {
        issuer: Set(registration.issuer.clone()),
        redirect_kind: Set(LOOPBACK.into()),
        client_id: Set(registration.client_id.clone()),
        registration: Set(kind),
        redirect_uri: Set(registration.redirect_uri.clone()),
        secret_ref: Set(registration.secret_ref.clone()),
        token_endpoint_auth_method: Set(registration.auth_method.clone()),
        created_at: Set(Utc::now()),
    }
    .insert(&txn)
    .await?;
    txn.commit().await?;
    Ok(())
}

/// Forgets the client registered for `issuer` if it is still `client_id`;
/// none, or another, is fine.
pub async fn forget_client_registration(
    conn: &DatabaseConnection,
    issuer: &str,
    client_id: &str,
) -> Result<(), StoreError> {
    oauth_registration::Entity::delete_many()
        .filter(oauth_registration::Column::Issuer.eq(issuer))
        .filter(oauth_registration::Column::RedirectKind.eq(LOOPBACK))
        .filter(oauth_registration::Column::ClientId.eq(client_id))
        .exec(conn)
        .await?;
    Ok(())
}

/// Forgets the client registered for `issuer`; none is fine.
pub async fn forget_registration(
    conn: &DatabaseConnection,
    issuer: &str,
) -> Result<(), StoreError> {
    forget(conn, issuer).await
}

async fn forget(conn: &impl ConnectionTrait, issuer: &str) -> Result<(), StoreError> {
    oauth_registration::Entity::delete_by_id((issuer.to_string(), LOOPBACK.to_string()))
        .exec(conn)
        .await?;
    Ok(())
}
