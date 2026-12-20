import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import axios, { AxiosError } from 'axios';

process.env.API_KEY = 'legacy';
process.env.USERNAME = 'tester';
process.env.X_READ_ORIGIN = 'https://read.example/';
process.env.X_READ_KEY = 'new';
const { default: getFollowings } = await import('../src/getFollowings.ts');
const { default: getRecentTweets } = await import('../src/getRecentTweets.ts');

test('one origin for both reads and no repeated cursor requests', async t => {
    t.mock.method(fs, 'mkdir', async () => {});
    t.mock.method(fs, 'writeFile', async () => {});
    t.mock.method(globalThis, 'setTimeout', fn => queueMicrotask(fn));
    let pages = 0;
    const get = t.mock.method(axios, 'get', async () => ({
        data: {
            code: 0,
            status: 'success',
            followings: [{ id: '1', userName: 'alice' }],
            data: { tweets: [{ id: '42', createdAt: new Date().toISOString() }] },
            next_cursor: 'same',
            has_next_page: ++pages < 4,
        },
    }));
    const users = await getFollowings();
    assert.equal(users.length, 1);
    assert.equal(pages, 2);
    pages = 0;
    const posts = await getRecentTweets(users[0].userName);
    assert.equal(posts.length, 1);
    assert.equal(pages, 2);
    for (const [i, call] of get.mock.calls.entries()) {
        const [url, options] = call.arguments;
        const path = i < 2 ? 'followings' : 'last_tweets';
        assert.equal(url, 'https://read.example/twitter/user/' + path);
        assert.equal(options.headers['X-API-Key'], 'new');
        assert.equal(options.maxRedirects, 0);
    }
});

test('retired services fail before retries or cached fan-out', async t => {
    const get = t.mock.method(axios, 'get', async () => {
        throw new AxiosError('gone', undefined, undefined, undefined, { status: 410 });
    });
    const cache = t.mock.method(fs, 'readFile', async () => '[{"id":"cached"}]');
    await assert.rejects(getFollowings(), /410/);
    await assert.rejects(getRecentTweets('alice'), /410/);
    assert.equal(get.mock.callCount(), 2);
    assert.equal(cache.mock.callCount(), 0);
});

test('a partial override cannot borrow API_KEY', async t => {
    const get = t.mock.method(axios, 'get', async () => { throw new Error('unexpected request'); });
    const old = process.env.X_READ_KEY;
    t.after(() => { process.env.X_READ_KEY = old; });
    process.env.X_READ_KEY = '';
    await assert.rejects(getRecentTweets('alice'), /X_READ_KEY/);
    assert.equal(get.mock.callCount(), 0);
});

test('temporary failures still use the existing following cache', async t => {
    t.mock.method(globalThis, 'setTimeout', fn => queueMicrotask(fn));
    const get = t.mock.method(axios, 'get', async () => {
        throw new AxiosError('temporary', undefined, undefined, undefined, { status: 503 });
    });
    t.mock.method(fs, 'readFile', async () => '[{"id":"cached"}]');
    assert.deepEqual(await getFollowings(), [{ id: 'cached' }]);
    assert.equal(get.mock.callCount(), 3);
});
