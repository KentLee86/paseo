import { describe, expect, it } from "vitest";
import { liveStatusCopyFor } from "./strings";
import { SUMMARY_STRINGS, summaryStringsFor } from "./summary-strings";

describe("summaryStringsFor", () => {
  it("uses Korean for Korean language tags", () => {
    expect(summaryStringsFor("ko-KR").finished).toBe("완료");
    expect(summaryStringsFor("ko").question).toBe("질문");
  });

  it("falls back to English", () => {
    expect(summaryStringsFor("en").finished).toBe("Finished");
    expect(summaryStringsFor(undefined).finished).toBe("Finished");
    expect(summaryStringsFor("ja").finished).toBe("Finished");
  });

  it("is the same table the app copy uses", () => {
    expect(liveStatusCopyFor("ko").summary).toBe(SUMMARY_STRINGS.ko);
    expect(liveStatusCopyFor("en-US").summary).toBe(SUMMARY_STRINGS.en);
  });
});
