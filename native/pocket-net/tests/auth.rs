use pocket_net::{
    AUTH_DOMAIN, AuthMethod, TRUSTED_PEER_CREDENTIAL, is_valid_pairing_code, proof, proof_for,
    verify,
};

#[test]
fn pairing_code_proof_is_bound_to_nonces_and_code() {
    let server = [7u8; 32];
    let client = [9u8; 16];
    let expected = proof_for(
        AuthMethod::PairingCode,
        &server,
        &client,
        "correct-horse-battery",
    );
    assert!(verify(&expected, &expected));
    assert!(!verify(&expected, &expected[..31]));
    assert!(!verify(
        &expected,
        &proof_for(
            AuthMethod::TrustedPeer,
            &server,
            &client,
            "correct-horse-battery"
        )
    ));
    assert_ne!(
        expected,
        proof_for(
            AuthMethod::PairingCode,
            &[8u8; 32],
            &client,
            "correct-horse-battery"
        )
    );
    assert_ne!(
        expected,
        proof_for(
            AuthMethod::PairingCode,
            &server,
            &[10u8; 16],
            "correct-horse-battery"
        )
    );
    assert_ne!(
        expected,
        proof_for(AuthMethod::PairingCode, &server, &client, "wrong-code")
    );
}

#[test]
fn trusted_peer_uses_the_fixed_public_credential_and_own_domain() {
    let server = [1u8; 32];
    let client = [2u8; 16];
    let packet = proof_for(AuthMethod::TrustedPeer, &server, &client, "unused-code");
    assert_eq!(packet, proof(&server, &client, TRUSTED_PEER_CREDENTIAL));
    assert_ne!(packet, proof(&server, &client, b"trusted-peer "));

    let mut upstream = blake3::Hasher::new();
    upstream.update(b"other-auth-v1:");
    upstream.update(&server);
    upstream.update(&client);
    upstream.update(TRUSTED_PEER_CREDENTIAL);
    assert_ne!(packet, *upstream.finalize().as_bytes());
    assert_eq!(AUTH_DOMAIN, b"dshpocket-auth-v1:");
}

#[test]
fn fixed_proof_vector_does_not_drift() {
    let packet = proof(&[0x11; 32], &[0x22; 16], b"pairing-code");
    assert_eq!(
        packet,
        [
            0x80, 0x17, 0x88, 0x77, 0x28, 0x86, 0xe1, 0xd3, 0xf5, 0x2a, 0x3f, 0xc5, 0xfc, 0x62,
            0xf8, 0xa0, 0x45, 0xc7, 0x63, 0xac, 0x3f, 0xbf, 0x5a, 0x8f, 0xa8, 0xb7, 0xe1, 0x17,
            0x38, 0xaf, 0x95, 0x98,
        ]
    );
}

#[test]
fn pairing_code_format_matches_existing_bind_links() {
    assert!(is_valid_pairing_code("abc123"));
    assert!(is_valid_pairing_code("A-Z_09"));
    assert!(is_valid_pairing_code(&"a".repeat(128)));
    assert!(!is_valid_pairing_code("abc12"));
    assert!(!is_valid_pairing_code(&"a".repeat(129)));
    assert!(!is_valid_pairing_code("abc 123"));
    assert!(!is_valid_pairing_code("密码没有空格"));
    assert!(!is_valid_pairing_code("abc/123"));
}
