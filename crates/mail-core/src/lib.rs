//! Core of Ondura Mail.
//!
//! The design follows a "local first" approach: the UI only ever talks to the
//! local [`Store`]. Protocol adapters (IMAP/SMTP, Microsoft Graph, EWS, ...)
//! implement [`MailProvider`] and are driven by the [`SyncEngine`], which
//! mirrors remote state into the store and pushes local changes back.

pub mod categories;
pub mod error;
pub mod archive;
mod mimeparts;
pub mod model;
pub mod net;
pub mod photos;
pub mod preview;
pub mod provider;
pub mod secrets;
pub mod smime;
pub mod store;
pub mod sync;
mod transfer;
pub mod xml;

pub use error::{Error, Result};
pub use model::*;
pub use photos::PhotoCache;
pub use provider::{FetchedBody, FolderChanges, ImportMeta, MailProvider, Recipients, RemoteFolder, RemoteMessage, ServerScheduled};
pub use secrets::{MemorySecretStore, SecretStore};
pub use store::Store;
pub use sync::{BulkAction, BulkOutcome, OutboxItem, SyncEngine, SyncEvent};
pub use transfer::TransferSummary;
