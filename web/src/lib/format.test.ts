import { expect, it } from "vitest";
import { joules, kg, seconds, shortHash } from "./format";

it("formats numbers with units", () => {
  expect(joules(97.229)).toBe("97.2 J");
  expect(seconds(18.58)).toBe("18.58 s");
  expect(kg(2.5)).toBe("2.5 kg");
  expect(kg(3.125)).toBe("3.125 kg");
  expect(kg(5)).toBe("5 kg");
  expect(shortHash("dcdb5bc7cbb5844d53987d14940e72815402d177398cb25d82cf1fb584370753")).toBe(
    "dcdb5bc7…370753",
  );
});
