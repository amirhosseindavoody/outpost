import { expect, test } from "nsh/test";
import { imageExtension, imageLink, parentFolder } from "./pastedImage";

test("names the file a pasted image becomes and the link to it", () => {
  expect(imageExtension("image/png")).toBe("png");
  expect(imageExtension("image/jpeg")).toBe("jpg");
  expect(imageExtension("image/svg+xml; charset=utf-8")).toBe("svg");
  expect(imageExtension("text/plain")).toBe(undefined);
  expect(imageExtension("image/x-icon")).toBe(undefined);
  expect(parentFolder("docs/guide/intro.md")).toBe("docs/guide");
  expect(parentFolder("README.md")).toBe("");
  expect(imageLink("docs/guide/image-2.png")).toBe("![image](image-2.png)");
});
