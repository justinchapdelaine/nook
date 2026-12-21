import { expect, test } from "vitest";
import { bracketTags, kindsOf } from "./tag-formats";

const source = "Read <a1>the <b2>new</b2> guide</a1> and <b3>this</b3>";
const kinds = kindsOf(source);

test("Brackets carry only the number, and get their kind from the text sent", () => {
  const sent = bracketTags.encode(source);
  expect(sent).toBe("Read [1]the [2]new[/2] guide[/1] and [3]this[/3]");
  expect(bracketTags.decode(sent, kinds)).toBe(source);
  expect(bracketTags.decode("[ 1 ]x[/1] [9]y[/9]", kinds)).toBe("<a1>x</a1> <a9>y</a9>");
});
