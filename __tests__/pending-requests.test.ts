import { EventEmitter } from 'node:events';
import { MessageTransport, type TransportChannel } from '..';

type Messages = { echo: { request: [number]; response: number } };

function pair() {
    type Receive = Parameters<TransportChannel['onMessage']>[0];
    let toLeft: Receive;
    let toRight: Receive;
    const send = jest.fn((data: ArrayBuffer) => toRight(new MessageEvent('message', { data })));
    const left = new MessageTransport<Messages, Messages>({
        send,
        onMessage: receive => { toLeft = receive; },
    });
    const right = new MessageTransport<Messages, Messages>({
        send: (data: ArrayBuffer) => toLeft(new MessageEvent('message', { data })),
        onMessage: receive => { toRight = receive; },
    });
    return { left, right, send };
}

describe('MessageTransport pending requests', () => {
    it('should remove readiness and response listeners after repeated requests', async () => {
        const { left, right } = pair();
        const registrations = jest.spyOn(EventEmitter.prototype, 'on');
        try {
            const ready = left.waitUntilReady('echo');
            right.setHandler('echo', n => n);
            await ready;
            for (let i = 0; i < 100; i++) {
                await left.sendAndWait('echo', i);
                await left.trySendAndWait('echo', i);
            }
            for (const emitter of new Set<EventEmitter>(registrations.mock.contexts)) {
                const remaining = emitter.eventNames().filter(name =>
                    name === '*' || name === 'echo' || /^\d+-/.test(String(name)));
                expect(remaining).toEqual([]);
            }
        } finally {
            registrations.mockRestore();
        }
    });

    it('should match out-of-order responses when Math.random() returns the same value', async () => {
        const { left, right } = pair();
        let complete!: (result: number) => void;
        right.setHandler('echo', n => n === 1 ? new Promise<number>(resolve => { complete = resolve; }) : n);
        const random = jest.spyOn(Math, 'random').mockReturnValue(0.25);
        try {
            const first = left.trySendAndWait('echo', 1);
            await expect(left.sendAndWait('echo', 2)).resolves.toBe(2);
            complete(1);
            await expect(first).resolves.toBe(1);
        } finally {
            random.mockRestore();
        }
    });

    it('should skip trySendAndWait() and resume sendAndWait() when the handler is ready', async () => {
        const { left, right, send } = pair();
        const waiting = left.sendAndWait('echo', 1);
        await expect(left.trySendAndWait('echo', 2)).resolves.toBeUndefined();
        expect(send).not.toHaveBeenCalled();
        right.setHandler('echo', n => n);
        await expect(waiting).resolves.toBe(1);
        expect(send).toHaveBeenCalledTimes(1);
    });

    it('should resume pending requests when a generic handler is registered', async () => {
        const { left, right } = pair();
        const waiting = left.sendAndWait('echo', 7);
        right.setHandler((_type, [n], done) => done(n));
        await expect(waiting).resolves.toBe(7);
    });

    it.each(['sendAndWait', 'trySendAndWait'] as const)('%s should allow subsequent requests after send failures and remote rejections', async method => {
        const { left, right, send } = pair();
        right.setHandler('echo', n => {
            if (n < 0) throw new Error('Remote rejection');
            return n;
        });
        send.mockImplementationOnce(() => { throw new Error('Send failed'); });
        await expect(left[method]('echo', 0)).rejects.toThrow('Send failed');
        await expect(left[method]('echo', -1)).rejects.toThrow('Remote rejection');
        await expect(left[method]('echo', 1)).resolves.toBe(1);
    });
});
