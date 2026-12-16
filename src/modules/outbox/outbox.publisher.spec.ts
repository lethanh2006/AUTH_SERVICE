import { OutboxPublisher } from './outbox.publisher';

describe('Auth outbox relay', () => {
  function setup() {
    const event = {
      eventId: 'event-1',
      payload: { action: 'CREATE' },
      attempts: 2,
      requestId: 'req',
    };
    const outbox = {
      claimNext: jest.fn().mockResolvedValueOnce(event).mockResolvedValue(null),
      markPublished: jest.fn().mockResolvedValue(undefined),
      scheduleRetry: jest.fn().mockResolvedValue(undefined),
    };
    const rabbit = {
      isReady: jest.fn().mockReturnValue(true),
      publish: jest.fn().mockResolvedValue(undefined),
    };
    const publisher = new OutboxPublisher(
      outbox as never,
      rabbit as never,
      { get: jest.fn() } as never,
    );
    return { publisher, outbox, rabbit };
  }
  it('chỉ đánh dấu published sau khi broker confirm', async () => {
    const { publisher, outbox, rabbit } = setup();
    let confirm!: () => void;
    rabbit.publish.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          confirm = resolve;
        }),
    );
    const flush = publisher.flush();
    await new Promise((resolve) => setImmediate(resolve));
    expect(outbox.markPublished).not.toHaveBeenCalled();
    confirm();
    await flush;
    expect(outbox.markPublished).toHaveBeenCalledWith(
      'event-1',
      expect.any(String) as string,
    );
  });
  it('giữ record pending và backoff khi publish thất bại', async () => {
    const { publisher, outbox, rabbit } = setup();
    rabbit.publish.mockRejectedValue(new Error('Broker down'));
    await publisher.flush();
    expect(outbox.markPublished).not.toHaveBeenCalled();
    // attempts = 2 -> chờ 1000 * 2^2 ms
    expect(outbox.scheduleRetry).toHaveBeenCalledWith(
      'event-1',
      expect.any(String) as string,
      4000,
      'Error',
    );
  });
  it('không claim khi broker chưa sẵn sàng', async () => {
    const { publisher, outbox, rabbit } = setup();
    rabbit.isReady.mockReturnValue(false);
    await publisher.flush();
    expect(outbox.claimNext).not.toHaveBeenCalled();
  });
  it('không chạy hai batch cùng lúc trong một worker', async () => {
    const { publisher, outbox, rabbit } = setup();
    let confirm!: () => void;
    rabbit.publish.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          confirm = resolve;
        }),
    );
    const first = publisher.flush();
    await new Promise((resolve) => setImmediate(resolve));
    await publisher.flush();
    expect(outbox.claimNext).toHaveBeenCalledTimes(1);
    confirm();
    await first;
  });
  it('giới hạn thời gian chờ retry tối đa 5 phút', async () => {
    const { publisher, outbox, rabbit } = setup();
    outbox.claimNext.mockReset().mockResolvedValueOnce({
      eventId: 'event-9',
      payload: {},
      attempts: 30,
      requestId: 'req',
    });
    outbox.claimNext.mockResolvedValue(null);
    rabbit.publish.mockRejectedValue(new Error('down'));

    await publisher.flush();

    expect(outbox.scheduleRetry).toHaveBeenCalledWith(
      'event-9',
      expect.any(String) as string,
      256_000,
      'Error',
    );
  });
});
