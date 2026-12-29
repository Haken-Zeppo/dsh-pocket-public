use bytes::Bytes;
use pocket_net::{
    FrameDecoder, LinkMessage, MAX_PAYLOAD_BYTES, MessageError, MessageKind, SequencedLinkFrame,
    WIRE_HEADER_BYTES,
};

fn message(kind: MessageKind, payload: &[u8]) -> LinkMessage {
    LinkMessage::new(kind, Bytes::copy_from_slice(payload)).unwrap()
}

#[test]
fn text_and_binary_frames_round_trip() {
    for (seq, kind, payload) in [
        (0u64, MessageKind::Text, &"你好，DSH".as_bytes()[..]),
        (77, MessageKind::Text, &[0u8; 0][..]),
        (u64::MAX - 1, MessageKind::Binary, &[0, 255, 1, 254][..]),
    ] {
        let original = SequencedLinkFrame::new(seq, message(kind, payload));
        let encoded = original.encode();
        let decoded = SequencedLinkFrame::decode(&encoded).unwrap();
        assert_eq!(decoded, original);
        assert_eq!(&decoded.encode()[..], &encoded[..]);
    }
}

#[test]
fn oversized_payload_is_rejected_before_encode() {
    let oversized = vec![0; MAX_PAYLOAD_BYTES + 1];
    assert_eq!(
        LinkMessage::new(MessageKind::Binary, Bytes::from(oversized)),
        Err(MessageError::PayloadTooLarge {
            actual: MAX_PAYLOAD_BYTES + 1,
            limit: MAX_PAYLOAD_BYTES,
        })
    );
}

#[test]
fn malformed_frames_are_rejected() {
    let valid = SequencedLinkFrame::new(4, message(MessageKind::Binary, b"abcd")).encode();
    assert_eq!(
        SequencedLinkFrame::decode(&valid[..WIRE_HEADER_BYTES - 1]),
        Err(MessageError::TruncatedHeader)
    );
    assert_eq!(
        SequencedLinkFrame::decode(&valid[..valid.len() - 1]),
        Err(MessageError::TruncatedPayload {
            declared: 4,
            available: 3,
        })
    );
    let mut trailing = valid.to_vec();
    trailing.push(0);
    assert_eq!(
        SequencedLinkFrame::decode(&trailing),
        Err(MessageError::TrailingBytes { extra: 1 })
    );
    let mut unknown_kind = valid.to_vec();
    unknown_kind[8] = 9;
    assert_eq!(
        SequencedLinkFrame::decode(&unknown_kind),
        Err(MessageError::UnknownKind(9))
    );
    let mut oversized_declared = valid.to_vec();
    oversized_declared[9..13].copy_from_slice(&((MAX_PAYLOAD_BYTES + 1) as u32).to_be_bytes());
    assert_eq!(
        SequencedLinkFrame::decode(&oversized_declared),
        Err(MessageError::PayloadTooLarge {
            actual: MAX_PAYLOAD_BYTES + 1,
            limit: MAX_PAYLOAD_BYTES,
        })
    );
}

#[test]
fn decoder_waits_for_arbitrary_chunks_and_two_frames() {
    let first = SequencedLinkFrame::new(10, message(MessageKind::Text, b"first"));
    let second = SequencedLinkFrame::new(11, message(MessageKind::Binary, &[0, 1, 2, 3]));
    let combined = [first.encode(), second.encode()].concat();
    let mut decoder = FrameDecoder::new();

    decoder.push(&combined[..3]);
    assert_eq!(decoder.next_frame().unwrap(), None);
    assert_eq!(decoder.buffered_len(), 3);

    decoder.push(&combined[3..11]);
    assert_eq!(decoder.next_frame().unwrap(), None);

    decoder.push(&combined[11..]);
    assert_eq!(decoder.next_frame().unwrap(), Some(first));
    assert_eq!(decoder.next_frame().unwrap(), Some(second));
    assert_eq!(decoder.next_frame().unwrap(), None);
    assert_eq!(decoder.buffered_len(), 0);
}
