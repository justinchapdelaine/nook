import { expect, test } from "vitest";
import { bracketTags, htmlTags, kindsOf } from "./tag-formats";

const source = "Read <a1>the <b2>new</b2> guide</a1> and <b3>this</b3>";
const kinds = kindsOf(source);

test("HTML tags go out with real names and come back as Nook's", () => {
  const sent = htmlTags.encode(source);
  expect(sent).toBe("Read <a id=1>the <b id=2>new</b> guide</a> and <b id=3>this</b>");
  expect(htmlTags.decode(sent, kinds)).toBe(source);
  // Quotes, case and spaces a model adds are read too.
  expect(htmlTags.decode('Lis <A id="1">le guide</A> et < b id=3 >ça</ b >', kinds)).toBe(
    "Lis <a1>le guide</a1> et <b3>ça</b3>",
  );
});

test("A closing HTML tag closes the latest open tag of its name", () => {
  // The model moved the bold out of the link: the tags read back that way, and Nook's check turns it down.
  expect(htmlTags.decode("<a id=1>le guide</a> <b id=2>nouveau</b>", kinds)).toBe("<a1>le guide</a1> <b2>nouveau</b2>");
  // One with nothing to close stays as written, so its brackets show.
  expect(htmlTags.decode("le guide</a>", kinds)).toBe("le guide</a>");
});

test("Brackets carry only the number, and get their kind from the text sent", () => {
  const sent = bracketTags.encode(source);
  expect(sent).toBe("Read [1]the [2]new[/2] guide[/1] and [3]this[/3]");
  expect(bracketTags.decode(sent, kinds)).toBe(source);
  expect(bracketTags.decode("[ 1 ]x[/1] [9]y[/9]", kinds)).toBe("<a1>x</a1> <a9>y</a9>");
});
