import {stockSummary,type StockLedger,type StockLedgerV2} from '../packages/domain/src/stock.ts';
export function v1Ledger(ledger:StockLedgerV2):StockLedger{
 const result=ledger as StockLedger;stockSummary(result);return result;
}
