/**
 * 規則篩選設定 —— 改完重新 `npm run deploy` 即可。
 * 沒通過規則的文章仍會存進 D1 (rule_passed = 0)，但不會送去給模型打分，省錢。
 */
export interface Rules {
  /** 只看標題 [分類] 是這些的文章 */
  categories: string[];
  /** 略過 Re: / Fw: 回文 */
  skipReplies: boolean;
  /** 標題含這些字就略過 (不分大小寫) */
  titleExclude: string[];
  /** 內文含這些字就略過 */
  excludeKeywords: string[];
  /** 非空時，標題 / 說明 / 開發環境至少要命中其中一個 */
  includeKeywords: string[];
  /** 預算下限 (新台幣)，依預算型態分開設定；預算只寫上限時用上限比 */
  minBudget: { fixed: number; hourly: number; monthly: number };
  /** 預算寫「面議 / 可議」是否放行 */
  allowNegotiable: boolean;
  /** 沒寫預算是否放行 */
  allowUnknownBudget: boolean;
  /** 工期最短超過這個天數就略過 (null = 不限) */
  maxDurationDays: number | null;
  /** 工期最長還短於這個天數就略過，太趕 (null = 不限) */
  minDurationDays: number | null;
  /** 只要可遠端的案子 (遠端不確定的也會被擋) */
  requireRemote: boolean;
  /** 非空時，地區需含其中一個，或可遠端 */
  locations: string[];
}

export const RULES: Rules = {
  categories: ["發案"],
  skipReplies: true,
  titleExclude: ["已徵得", "已徵到", "已找到", "已結案", "已截止", "徵到了", "已解決", "已修復", "close", "結案"],
  excludeKeywords: ["代寫作業", "寫作業", "作業代寫", "論文代寫", "外掛", "刷單", "博弈"],
  includeKeywords: [],
  minBudget: { fixed: 5_000, hourly: 200, monthly: 20_000 },
  allowNegotiable: true,
  allowUnknownBudget: true,
  maxDurationDays: null,
  minDurationDays: null,
  requireRemote: false,
  locations: [],
};
