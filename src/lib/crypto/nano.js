import { FetchError, fetchJson } from '$lib/net.js';
import { t } from '$lib/i18n/i18n.svelte.js';
import { formatAmount } from './format.js';

/** Transactions loaded per address, like the first page of the other chains. */
const HISTORY_COUNT = 25;

/**
 * Summary row whose label and value are translated when read, so they follow language changes.
 * @param {string} labelKey
 * @param {() => string} value
 */
function row(labelKey, value) {
	return {
		get label() {
			return t(labelKey);
		},
		get value() {
			return value();
		}
	};
}

/**
 * Describes a block of `account_history` from the point of view of the account.
 * A Nano block carries no fee, and sends to oneself show up as 'self'.
 * @param {any} block
 * @param {string} address
 */
export function parseNanoBlock(block, address) {
	const self = block.account === address;
	const seconds = Number(block.local_timestamp);
	return {
		id: block.hash,
		time: seconds > 0 ? new Date(seconds * 1000) : null,
		confirmed: block.confirmed !== 'false',
		failed: false,
		coinbase: false,
		direction: self ? 'self' : block.type === 'send' ? 'out' : 'in',
		amount: BigInt(block.amount ?? 0),
		fee: null,
		method: null,
		counterparties: block.account && !self ? [block.account] : []
	};
}

/**
 * Loads balance, receivable amount, block count, representative and latest blocks of a Nano
 * account from a node's JSON-RPC. An account that has never received anything is not opened yet:
 * the node answers "Account not found", but it may already have funds waiting to be received.
 * @param {{ api: string, decimals: number, displayDecimals: number, symbol: string }} chain
 * @param {string} address
 * @param {{ signal?: AbortSignal, fetch?: typeof fetch }} [options]
 */
export async function fetchNanoAddress(chain, address, options = {}) {
	const host = new URL(chain.api).host;
	/** @param {Record<string, string>} body */
	const rpc = async (body) => {
		const answer = await fetchJson(chain.api, {
			...options,
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		});
		if (!answer || (answer.error && answer.error !== 'Account not found')) {
			throw new FetchError(t('common.invalidResponse', { host }));
		}
		return answer.error ? null : answer;
	};
	const [balance, info, history] = await Promise.all([
		rpc({ action: 'account_balance', account: address }),
		rpc({ action: 'account_info', account: address, representative: 'true' }),
		rpc({ action: 'account_history', account: address, count: String(HISTORY_COUNT) })
	]);

	const receivable = BigInt(balance?.receivable ?? balance?.pending ?? 0);
	const extra = [];
	if (!info) extra.push(row('crypto.row.accountType', () => t('crypto.nanoUnopened')));
	if (receivable > 0n) {
		extra.push(row('crypto.row.receivable', () => formatAmount(receivable, chain)));
	}
	if (info?.representative) extra.push(row('crypto.row.representative', () => info.representative));

	return {
		balance: BigInt(balance?.balance ?? 0),
		received: null,
		sent: null,
		txCount: Number(info?.block_count ?? 0),
		pendingTxCount: 0,
		extra,
		txs: (Array.isArray(history?.history) ? history.history : []).map((block) =>
			parseNanoBlock(block, address)
		)
	};
}
