import { describe, expect, it } from 'vitest';
import { CHAINS } from './chains.js';
import { fetchNanoAddress, parseNanoBlock } from './nano.js';
import { traceAddress } from './trace.js';

const ME = 'nano_3t6k35gi95xu6tergt6p69ck76ogmitsa8mnijtpxm9fkcm736xtoncuohr3';
const OTHER = 'nano_1ipx847tk8o46pwxt5qjdbncjqcbwcc1rrmqnkztrfjy5k7z4imsrata9est';
const REP = 'nano_1stofnrxuz3cai7ze75o174bpm7scwj9jn3nxsn8ntzg784jf1gzn1jjdkou';
const XNO = 10n ** 30n;

/** Block of account_history, in the shape a node returns. */
function block(hash, type, account, amount, timestamp = '1700000000', confirmed = 'true') {
	return { type, account, amount, local_timestamp: timestamp, height: '1', hash, confirmed };
}

/**
 * Fake node: answers each RPC action with a fixed body and records the requests.
 * @param {Record<string, unknown>} answers by action
 */
function fakeNode(answers) {
	const requests = [];
	const fetch = async (url, init) => {
		const body = JSON.parse(init.body);
		requests.push({ url, method: init.method, body });
		const answer = answers[body.action];
		if (answer === undefined) return new Response('{"error":"Unknown command"}', { status: 200 });
		return new Response(JSON.stringify(answer), { status: 200 });
	};
	return { fetch, requests };
}

describe('parseNanoBlock', () => {
	it('reads sends, receives and sends to oneself', () => {
		expect(parseNanoBlock(block('A1', 'receive', OTHER, String(2n * XNO)), ME)).toMatchObject({
			id: 'A1',
			direction: 'in',
			amount: 2n * XNO,
			fee: null,
			confirmed: true,
			counterparties: [OTHER]
		});
		expect(parseNanoBlock(block('A2', 'send', OTHER, '1'), ME)).toMatchObject({
			direction: 'out',
			amount: 1n
		});
		expect(parseNanoBlock(block('A3', 'send', ME, '5'), ME)).toMatchObject({
			direction: 'self',
			counterparties: []
		});
	});

	it('keeps the time unknown when the node has no timestamp', () => {
		const tx = parseNanoBlock(block('A4', 'receive', OTHER, '1', '0', 'false'), ME);
		expect(tx.time).toBeNull();
		expect(tx.confirmed).toBe(false);
		expect(parseNanoBlock(block('A5', 'receive', OTHER, '1'), ME).time).toEqual(
			new Date(1700000000 * 1000)
		);
	});
});

describe('fetchNanoAddress', () => {
	it('posts JSON-RPC actions and combines balance, info and history', async () => {
		const node = fakeNode({
			account_balance: { balance: String(3n * XNO), receivable: String(XNO / 2n) },
			account_info: { block_count: '44', representative: REP },
			account_history: {
				account: ME,
				history: [block('B2', 'send', OTHER, String(XNO)), block('B1', 'receive', OTHER, '7')]
			}
		});
		const data = await fetchNanoAddress(CHAINS.nano, ME, { fetch: node.fetch });

		expect(node.requests.every((r) => r.url === CHAINS.nano.api && r.method === 'POST')).toBe(true);
		expect(node.requests.map((r) => r.body.action).sort()).toEqual([
			'account_balance',
			'account_history',
			'account_info'
		]);
		expect(data.balance).toBe(3n * XNO);
		expect(data.txCount).toBe(44);
		expect(data.received).toBeNull();
		expect(data.txs.map((tx) => tx.direction)).toEqual(['out', 'in']);
		expect(data.extra).toContainEqual({ label: 'Receivable (not yet received)', value: '0.5 XNO' });
		expect(data.extra).toContainEqual({ label: 'Representative', value: REP });
	});

	it('shows an account that is not opened yet, with what waits for it', async () => {
		const node = fakeNode({
			account_balance: { balance: '0', pending: String(XNO), receivable: String(XNO) },
			account_info: { error: 'Account not found' },
			account_history: { error: 'Account not found' }
		});
		const data = await fetchNanoAddress(CHAINS.nano, OTHER, { fetch: node.fetch });
		expect(data.balance).toBe(0n);
		expect(data.txCount).toBe(0);
		expect(data.txs).toEqual([]);
		expect(data.extra).toContainEqual({
			label: 'Account type',
			value: 'Not opened yet (no blocks)'
		});
		expect(data.extra).toContainEqual({ label: 'Receivable (not yet received)', value: '1 XNO' });
	});

	it('fails on any other node error instead of showing an empty account', async () => {
		const node = fakeNode({
			account_balance: { error: 'Bad account number' },
			account_info: { block_count: '1' },
			account_history: { history: '' }
		});
		await expect(fetchNanoAddress(CHAINS.nano, ME, { fetch: node.fetch })).rejects.toThrow(
			/rainstorm\.city/
		);
	});
});

describe('traceAddress on Nano', () => {
	it('uses the node and derives the activity range', async () => {
		const node = fakeNode({
			account_balance: { balance: '9', receivable: '0' },
			account_info: { block_count: '2', representative: REP },
			account_history: {
				history: [
					block('C2', 'receive', OTHER, '4', '2000'),
					block('C1', 'receive', OTHER, '5', '1000')
				]
			}
		});
		const result = await traceAddress({ chain: 'nano', address: ME }, { fetch: node.fetch });
		expect(result.balance).toBe(9n);
		expect(result.firstSeen).toEqual(new Date(1000 * 1000));
		expect(result.lastSeen).toEqual(new Date(2000 * 1000));
	});
});
