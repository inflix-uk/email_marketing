import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { canMoveFolder, childrenOf, cleanFolderName, flattenTree, folderNameKey, pathTo, subtreeIds, type FolderNode } from "./tree";

const folders: FolderNode[] = [
  { id: "brand", name: "Brand", parentId: null },
  { id: "logos", name: "Logos", parentId: "brand" },
  { id: "old", name: "Old", parentId: "logos" },
  { id: "products", name: "products", parentId: null },
  { id: "phones", name: "Phones 10", parentId: "products" },
  { id: "phones2", name: "Phones 9", parentId: "products" },
];

describe("cleanFolderName", () => {
  test("trims and collapses spaces", () => {
    assert.deepEqual(cleanFolderName("  Summer   sale  "), { ok: true, name: "Summer sale" });
  });
  test("rejects empty, too long and slashes", () => {
    assert.equal(cleanFolderName("   ").ok, false);
    assert.equal(cleanFolderName("x".repeat(81)).ok, false);
    assert.equal(cleanFolderName("a/b").ok, false);
    assert.equal(cleanFolderName("a\\b").ok, false);
  });
  test("drops control characters", () => {
    assert.deepEqual(cleanFolderName("Zextons\u0000\n Deals"), { ok: true, name: "Zextons Deals" });
  });
  test("name key ignores case", () => {
    assert.equal(folderNameKey("Zextons Deals"), folderNameKey("zextons DEALS"));
  });
});

describe("folder tree", () => {
  test("children sorted by name, numbers in order, case-insensitive", () => {
    assert.deepEqual(childrenOf(folders, null).map((f) => f.id), ["brand", "products"]);
    assert.deepEqual(childrenOf(folders, "products").map((f) => f.id), ["phones2", "phones"]);
  });

  test("subtree includes the folder and everything below", () => {
    assert.deepEqual(subtreeIds(folders, "brand").sort(), ["brand", "logos", "old"]);
    assert.deepEqual(subtreeIds(folders, "old"), ["old"]);
  });

  test("path from the top", () => {
    assert.deepEqual(pathTo(folders, "old").map((f) => f.name), ["Brand", "Logos", "Old"]);
    assert.deepEqual(pathTo(folders, null), []);
    assert.deepEqual(pathTo(folders, "missing"), []);
  });

  test("a folder can't move into itself or below itself", () => {
    assert.equal(canMoveFolder(folders, "brand", "brand"), false);
    assert.equal(canMoveFolder(folders, "brand", "old"), false);
    assert.equal(canMoveFolder(folders, "brand", "products"), true);
    assert.equal(canMoveFolder(folders, "old", null), true);
  });

  test("flatten gives tree order with depth", () => {
    assert.deepEqual(
      flattenTree(folders).map(({ folder, depth }) => `${depth}:${folder.id}`),
      ["0:brand", "1:logos", "2:old", "0:products", "1:phones2", "1:phones"],
    );
  });

  test("a cycle in stored data doesn't loop forever", () => {
    const broken: FolderNode[] = [
      { id: "a", name: "A", parentId: "b" },
      { id: "b", name: "B", parentId: "a" },
    ];
    assert.deepEqual(subtreeIds(broken, "a").sort(), ["a", "b"]);
    assert.equal(pathTo(broken, "a").length, 2);
    assert.deepEqual(flattenTree(broken), []);
  });
});
