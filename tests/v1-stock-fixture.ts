import {stockSummary,type StockLedger,type StockLedgerV4} from '../packages/domain/src/stock.ts';
export function v1Ledger(ledger:StockLedgerV4):StockLedger{
 const result=ledger as StockLedger;stockSummary(result);return result;
}
