import { describe, expect, it } from "vitest";
import { extractModelOutput, parseDurationEstimate, parseScoreOutput } from "../src/score";
import { fmtDuration } from "../src/views";

const M = "@cf/qwen/qwen3-30b-a3b-fp8";

describe("extractModelOutput", () => {
  it("JSON 模式回傳物件", () => {
    const obj = { score: 80 };
    expect(extractModelOutput({ response: obj })).toBe(obj);
  });
  it("OpenAI 風格 choices", () => {
    expect(extractModelOutput({ choices: [{ message: { role: "assistant", content: '{"score":1}' } }] })).toBe(
      '{"score":1}',
    );
  });
  it("純字串", () => {
    expect(extractModelOutput("hi")).toBe("hi");
  });
  it("看不懂的格式丟錯", () => {
    expect(() => extractModelOutput({ foo: 1 })).toThrow();
  });
});

describe("parseScoreOutput", () => {
  it("物件直接轉換並夾住分數", () => {
    const r = parseScoreOutput({ score: 120.4, verdict: "apply", summary: " 好案 ", pros: ["a"], risks: [] }, M);
    expect(r).toEqual({ score: 100, verdict: "apply", summary: "好案", pros: ["a"], risks: [], duration: null, model: M });
  });

  it("文字裡夾帶思考過程與 code fence 也能抓出 JSON", () => {
    const text = `<think>
先想一下 {不是 JSON}
</think>
\`\`\`json
{"score": 72, "verdict": "maybe", "summary": "後台系統", "pros": ["需求清楚"], "risks": ["預算偏低"]}
\`\`\``;
    const r = parseScoreOutput(text, M);
    expect(r.score).toBe(72);
    expect(r.verdict).toBe("maybe");
    expect(r.risks).toEqual(["預算偏低"]);
  });

  it("verdict 缺漏或亂寫時依分數推回", () => {
    expect(parseScoreOutput({ score: 85, verdict: "yes" }, M).verdict).toBe("apply");
    expect(parseScoreOutput({ score: 65 }, M).verdict).toBe("maybe");
    expect(parseScoreOutput('{"score": "30"}', M).verdict).toBe("skip");
  });

  it("沒有 JSON 或分數不是數字就丟錯", () => {
    expect(() => parseScoreOutput("我覺得不錯", M)).toThrow();
    expect(() => parseScoreOutput({ score: "高" }, M)).toThrow();
  });
});

describe("工期推估", () => {
  it("正常範圍", () => {
    const r = parseScoreOutput({ score: 70, duration_min_days: 14, duration_max_days: 30, urgent: false }, M);
    expect(r.duration).toEqual({ minDays: 14, maxDays: 30, urgent: false });
  });
  it("沒有線索就是 null", () => {
    expect(parseScoreOutput({ score: 70, duration_min_days: null, duration_max_days: null }, M).duration).toBeNull();
    expect(parseScoreOutput({ score: 70 }, M).duration).toBeNull();
  });
  it("只給一個值當固定天數、前後顛倒會對調", () => {
    expect(parseDurationEstimate({ duration_max_days: 7 })).toEqual({ minDays: 7, maxDays: 7, urgent: false });
    expect(parseDurationEstimate({ duration_min_days: 30, duration_max_days: 10 })).toMatchObject({ minDays: 10, maxDays: 30 });
  });
  it("不合理的天數 (0、負數、超過兩年、不是數字) 當作沒有", () => {
    expect(parseDurationEstimate({ duration_min_days: 0, duration_max_days: -3 })).toBeNull();
    expect(parseDurationEstimate({ duration_min_days: 9999, duration_max_days: "很久" })).toBeNull();
  });
  it("沒有天數但判斷為急件，仍保留急件", () => {
    expect(parseDurationEstimate({ duration_min_days: null, urgent: true })).toEqual({ minDays: null, maxDays: null, urgent: true });
  });
});

describe("工期顯示", () => {
  const base = { duration_min_days: 14, duration_max_days: 30, urgent: 0 };
  it("發案人寫的直接顯示，模型推估的加「約」", () => {
    expect(fmtDuration({ ...base, duration_source: "parsed" })).toBe("14~30天");
    expect(fmtDuration({ ...base, duration_source: "model" })).toBe("約14~30天");
    expect(fmtDuration({ ...base, duration_source: "model", urgent: 1 })).toBe("約14~30天（急）");
    expect(fmtDuration({ duration_min_days: null, duration_max_days: null, urgent: 0, duration_source: null })).toBe("—");
  });
});
