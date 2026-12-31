// Display-only fields for an explicitly saved historical document. Source
// amounts, canonical title and original notices are kept intact.
export type DocumentHistory={readonly version:number;readonly templateRevision:number;readonly sourceRevision:number;readonly sourceLabel:string;readonly note:string};
export function historyFields(history?:DocumentHistory):readonly {label:string;value:string|number}[]{
 if(!history)return [];
 return [{label:'Сохранённая версия',value:history.version},{label:history.sourceLabel,value:history.sourceRevision},
  ...(history.templateRevision===0?[{label:'Версия оформления',value:0}]:[]),
  {label:'Тип копии',value:'Исторический сохранённый документ. Данные не обновляются автоматически; актуальные оплаты, задолженности и наличие не подтверждаются.'},
  ...(history.note?[{label:'Примечание продавца',value:history.note}]:[])];
}
export function historyLines(history?:DocumentHistory):string[]{return historyFields(history).map(f=>f.label+': '+f.value);}
