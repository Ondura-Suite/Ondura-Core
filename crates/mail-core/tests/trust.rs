//! A certificate the user trusts by hand counts for the server it was
//! trusted for, on a real TLS connection. The certificate in `fixtures` is
//! self-signed and made for this test only.

use std::sync::Arc;

use ondura_mail_core::net;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName};
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};

#[tokio::test]
async fn a_trusted_certificate_is_not_accepted_from_another_server() {
    let cert = CertificateDer::from(include_bytes!("fixtures/selfsigned.crt.der").to_vec());
    let key = PrivateKeyDer::try_from(include_bytes!("fixtures/selfsigned.key.der").to_vec()).unwrap();
    let server = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![cert.clone()], key)
        .unwrap();
    let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(server));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            let acceptor = acceptor.clone();
            tokio::spawn(async move {
                if let Ok(mut tls) = acceptor.accept(tcp).await {
                    let _ = tls.write_all(b"hello").await;
                    let _ = tls.shutdown().await;
                }
            });
        }
    });
    // The same server and certificate each time; only the name it is reached under differs.
    let reached_as = |name: &'static str| async move {
        let tcp = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        tokio_rustls::TlsConnector::from(net::tls_client_config()).connect(ServerName::try_from(name).unwrap(), tcp).await.is_ok()
    };
    let fp = net::fingerprint(&cert);

    assert!(!reached_as("mail.home.example").await, "a self-signed certificate is refused");
    net::set_trusted_certificates([net::trust_key("mail.home.example", &fp)]);
    assert!(reached_as("mail.home.example").await, "trusted for this server");
    assert!(reached_as("Mail.Home.Example").await);
    assert!(!reached_as("login.bank.example").await, "but not from any other server");
    assert!(!reached_as("127.0.0.1").await);
    // An entry of an earlier version (the fingerprint alone) opens nothing.
    net::set_trusted_certificates([fp.clone()]);
    assert!(!reached_as("mail.home.example").await);
    net::set_trusted_certificates(Vec::<String>::new());
}
