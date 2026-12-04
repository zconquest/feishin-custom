/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite'))('esbuild');
const result = await build({
    bundle: true,
    entryPoints: ['src/renderer/features/discovery/api/availability-check-queue.ts'],
    format: 'esm',
    platform: 'node',
    write: false,
});
const { runAvailabilityCheck } = await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`
);
const releases = [];
let active = 0;
let maximum = 0;
let cancelledRan = false;
const work = () =>
    new Promise((resolve) => {
        active++;
        maximum = Math.max(maximum, active);
        releases.push(() => {
            active--;
            resolve('complete');
        });
    });
const first = runAvailabilityCheck(work, new AbortController().signal);
const second = runAvailabilityCheck(work, new AbortController().signal);
const cancelled = new AbortController();
const cancelledResult = runAvailabilityCheck(async () => {
    cancelledRan = true;
}, cancelled.signal).catch((error) => error);
const third = runAvailabilityCheck(work, new AbortController().signal);
assert.equal(releases.length, 2, 'Only two metadata jobs start together');
cancelled.abort(new Error('Navigation changed'));
assert.match((await cancelledResult).message, /Navigation changed/);
releases[0]();
await first;
await new Promise((resolve) => setImmediate(resolve));
assert.equal(releases.length, 3, 'Completing a job starts the next uncancelled request');
assert.equal(cancelledRan, false, 'Navigation cancels queued metadata work');
releases[1]();
releases[2]();
await Promise.all([second, third]);
assert.equal(maximum, 2);
await assert.rejects(
    runAvailabilityCheck(async () => {
        throw new Error('Metadata unavailable');
    }, new AbortController().signal),
    /Metadata unavailable/,
);
assert.equal(
    await runAvailabilityCheck(async () => 'recovered', new AbortController().signal),
    'recovered',
    'Failure releases the queue slot',
);
const alreadyCancelled = new AbortController();
alreadyCancelled.abort(new Error('Already cancelled'));
await assert.rejects(runAvailabilityCheck(work, alreadyCancelled.signal), /Already cancelled/);
console.log('PASS discovery metadata check concurrency, navigation cancellation, failure recovery');
const hold = [];
const blockers = [0, 1].map(() =>
    runAvailabilityCheck(
        () => new Promise((resolve) => hold.push(resolve)),
        new AbortController().signal,
    ),
);
const order = [];
const background = runAvailabilityCheck(async () => {
    order.push('background');
}, new AbortController().signal);
const visible = runAvailabilityCheck(
    async () => {
        order.push('visible');
    },
    new AbortController().signal,
    () => 1,
);
hold[0]();
await blockers[0];
await new Promise((resolve) => setImmediate(resolve));
await Promise.all([background, visible]);
assert.deepEqual(
    order,
    ['visible', 'background'],
    'Visible page checks take priority over waiting background checks',
);
hold[1]();
await blockers[1];
console.log('PASS visible page priority');
