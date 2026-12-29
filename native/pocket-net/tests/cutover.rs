use bytes::Bytes;
use pocket_net::{
    CutoverError, Delivery, DeliveryCursor, LinkMessage, MessageKind, ReplayLimits, ReplayWindow,
    SequencedLinkFrame,
};

fn binary(payload: &[u8]) -> LinkMessage {
    LinkMessage::new(MessageKind::Binary, Bytes::copy_from_slice(payload)).unwrap()
}

fn receive_delivered(cursor: &mut DeliveryCursor, frame: SequencedLinkFrame) -> SequencedLinkFrame {
    match cursor.receive(frame).unwrap() {
        Delivery::Delivered(frame) => frame,
        Delivery::Duplicate => panic!("expected a delivered frame"),
    }
}

#[test]
fn contiguous_delivery_and_cumulative_ack_clean_the_window() {
    let mut sender = ReplayWindow::new(ReplayLimits::default());
    let mut receiver = DeliveryCursor::new();
    let mut bytes = 0;

    for (index, payload) in [b"a".as_slice(), b"bb", b"ccc", b"dddd"]
        .into_iter()
        .enumerate()
    {
        let frame = sender.enqueue(binary(payload)).unwrap();
        assert_eq!(frame.seq(), index as u64);
        bytes += frame.encoded_len();
        let got = receive_delivered(&mut receiver, frame);
        assert_eq!(got.message().payload(), payload);
        assert_eq!(receiver.receipt(), index as u64 + 1);
    }
    assert_eq!(sender.pending_count(), 4);
    assert_eq!(sender.pending_bytes(), bytes);
    assert_eq!(sender.acknowledge(receiver.receipt()).unwrap(), bytes);
    assert!(sender.is_empty());
    assert_eq!(sender.acknowledged(), 4);
    assert_eq!(sender.next_seq(), 4);
}

#[test]
fn replay_starts_at_ack_and_receiver_ignores_duplicates() {
    let mut sender = ReplayWindow::new(ReplayLimits::default());
    let mut receiver = DeliveryCursor::new();
    let frames: Vec<_> = (0..6)
        .map(|index| sender.enqueue(binary(&[index])).unwrap())
        .collect();

    for frame in &frames[..4] {
        receive_delivered(&mut receiver, frame.clone());
    }
    // 发送端只收到前 2 条的确认，第 3、4 条已经被接收端交付但没有回执。
    sender.acknowledge(2).unwrap();
    let replay = sender.pending_frames();
    assert_eq!(
        replay
            .iter()
            .map(SequencedLinkFrame::seq)
            .collect::<Vec<_>>(),
        vec![2, 3, 4, 5]
    );
    assert_eq!(receiver.on_resume(sender.acknowledged()).unwrap(), 2);
    assert_eq!(
        receiver.receive(replay[0].clone()).unwrap(),
        Delivery::Duplicate
    );
    assert_eq!(
        receiver.receive(replay[1].clone()).unwrap(),
        Delivery::Duplicate
    );
    let fourth = receive_delivered(&mut receiver, replay[2].clone());
    assert_eq!(fourth.seq(), 4);
    receive_delivered(&mut receiver, replay[3].clone());
    assert_eq!(receiver.receipt(), 6);
    sender.acknowledge(receiver.receipt()).unwrap();
    assert!(sender.is_empty());
}

#[test]
fn window_is_bounded_by_count_and_bytes_and_recovers_after_ack() {
    let limits = ReplayLimits {
        max_messages: 2,
        max_bytes: 32,
    };
    let mut sender = ReplayWindow::new(limits);
    let first = sender.enqueue(binary(&[1u8; 3])).unwrap();
    let second = sender.enqueue(binary(&[2u8; 3])).unwrap();
    assert_eq!(sender.pending_count(), 2);
    assert_eq!(sender.pending_bytes(), 32);
    assert_eq!(
        sender.enqueue(binary(&[3u8; 3])),
        Err(CutoverError::WindowFull {
            messages: 2,
            bytes: 32,
            incoming_bytes: 16,
        })
    );
    assert_eq!(sender.next_seq(), 2);
    assert_eq!(sender.acknowledge(1).unwrap(), first.encoded_len());
    let third = sender.enqueue(binary(&[3u8; 3])).unwrap();
    assert_eq!(third.seq(), 2);
    assert_eq!(sender.pending_frames(), vec![second, third]);
}

#[test]
fn single_message_larger_than_budget_is_rejected_without_state_change() {
    let mut sender = ReplayWindow::new(ReplayLimits {
        max_messages: 2,
        max_bytes: 20,
    });
    let err = sender.enqueue(binary(&[0u8; 8])).unwrap_err();
    assert_eq!(
        err,
        CutoverError::MessageTooLarge {
            bytes: 13 + 8,
            limit: 20,
        }
    );
    assert_eq!(sender.next_seq(), 0);
    assert!(sender.is_empty());
}

#[test]
fn stale_ack_is_ignored_and_ahead_ack_is_rejected() {
    let mut sender = ReplayWindow::new(ReplayLimits::default());
    sender.enqueue(binary(b"a")).unwrap();
    sender.enqueue(binary(b"b")).unwrap();
    assert_eq!(sender.acknowledge(1).unwrap(), 14);
    assert_eq!(sender.acknowledge(0).unwrap(), 0);
    assert_eq!(sender.acknowledged(), 1);
    assert_eq!(
        sender.acknowledge(3),
        Err(CutoverError::AckAhead {
            delivered: 3,
            next_seq: 2,
        })
    );
    assert_eq!(sender.acknowledged(), 1);
}

#[test]
fn receiver_rejects_gaps_and_resume_ahead_of_delivery() {
    let mut sender = ReplayWindow::new(ReplayLimits::default());
    let frames: Vec<_> = (0..3)
        .map(|index| sender.enqueue(binary(&[index])).unwrap())
        .collect();
    let mut receiver = DeliveryCursor::new();
    assert_eq!(
        receiver.receive(frames[1].clone()),
        Err(CutoverError::SequenceGap {
            expected: 0,
            received: 1,
        })
    );
    assert_eq!(
        receiver.on_resume(1),
        Err(CutoverError::ResumeAckAhead {
            delivered: 0,
            acknowledged: 1,
        })
    );
    receive_delivered(&mut receiver, frames[0].clone());
    assert_eq!(receive_delivered(&mut receiver, frames[1].clone()).seq(), 1);
}

struct Lcg(u64);

impl Lcg {
    fn next(&mut self) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        self.0 >> 16
    }
}

#[test]
fn randomized_path_switches_preserve_every_message_once_in_order() {
    let limits = ReplayLimits {
        max_messages: 24,
        max_bytes: 1024,
    };
    let mut sender = ReplayWindow::new(limits);
    let mut receiver = DeliveryCursor::new();
    let mut expected: Vec<LinkMessage> = Vec::new();
    let mut rng = Lcg(0x5eed_d05e);

    for _ in 0..4000 {
        match rng.next() % 6 {
            0 | 1 => {
                let id = expected.len() as u32;
                let len = (rng.next() % 24) as usize + 1;
                let payload = (0..len)
                    .map(|offset| (id.wrapping_mul(31) ^ offset as u32) as u8)
                    .collect::<Vec<_>>();
                let message = binary(&payload);
                match sender.enqueue(message.clone()) {
                    Ok(frame) => {
                        assert_eq!(frame.seq(), id as u64);
                        expected.push(message);
                    }
                    Err(CutoverError::WindowFull { .. }) => {}
                    Err(other) => panic!("unexpected enqueue error: {other}"),
                }
            }
            2 | 3 => {
                let receipt = receiver.receipt();
                if let Some(frame) = sender
                    .pending_frames()
                    .into_iter()
                    .find(|f| f.seq() >= receipt)
                {
                    let delivered = receive_delivered(&mut receiver, frame);
                    assert_eq!(delivered.seq(), receipt);
                    assert_eq!(
                        delivered.message(),
                        expected
                            .get(receipt as usize)
                            .expect("delivered an unsent message")
                    );
                }
                if receipt > 0 && rng.next().is_multiple_of(2) {
                    let duplicate_seq = rng.next() % receipt;
                    let duplicate = SequencedLinkFrame::new(
                        duplicate_seq,
                        expected[duplicate_seq as usize].clone(),
                    );
                    assert_eq!(receiver.receive(duplicate).unwrap(), Delivery::Duplicate);
                }
            }
            4 => {
                let receipt = receiver.receipt();
                let acknowledged = sender.acknowledged();
                let delivered = acknowledged + rng.next() % (receipt - acknowledged + 1);
                sender.acknowledge(delivered).unwrap();
            }
            _ => {
                // 模拟换到新路径：从发送端最后的累计确认位置重放全部未确认消息。
                let _ = receiver.on_resume(sender.acknowledged()).unwrap();
                for frame in sender.pending_frames() {
                    let receipt = receiver.receipt();
                    let result = receiver.receive(frame.clone()).unwrap();
                    if frame.seq() < receipt {
                        assert_eq!(result, Delivery::Duplicate);
                    } else {
                        match result {
                            Delivery::Delivered(got) => {
                                assert_eq!(got.seq(), receipt);
                                assert_eq!(got.message(), &expected[receipt as usize]);
                            }
                            Delivery::Duplicate => panic!("first undelivered replay was duplicate"),
                        }
                    }
                }
            }
        }

        assert_eq!(sender.next_seq() as usize, expected.len());
        assert_eq!(
            sender.pending_count() as u64,
            sender.next_seq() - sender.acknowledged()
        );
        assert!(receiver.receipt() >= sender.acknowledged());
        assert!(receiver.receipt() <= sender.next_seq());
        assert_eq!(
            sender.pending_bytes(),
            sender
                .pending_frames()
                .iter()
                .map(SequencedLinkFrame::encoded_len)
                .sum::<usize>()
        );
    }

    while receiver.receipt() < sender.next_seq() {
        let receipt = receiver.receipt();
        let frame = sender
            .pending_frames()
            .into_iter()
            .find(|f| f.seq() == receipt)
            .expect("undelivered sequence remains in the replay window");
        let delivered = receive_delivered(&mut receiver, frame);
        assert_eq!(delivered.message(), &expected[receipt as usize]);
    }
    sender.acknowledge(receiver.receipt()).unwrap();
    assert!(sender.is_empty());
    assert_eq!(receiver.receipt() as usize, expected.len());
    assert!(
        expected.len() > 500,
        "the randomized run should actually send many messages"
    );
}
