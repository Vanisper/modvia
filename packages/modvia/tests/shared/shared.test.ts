import { runInNewContext } from "node:vm";
import { describe, expect, test } from "vite-plus/test";
import {
  cloneAndDeepFreeze,
  isObject,
  isObjectPrototype,
  isPlainObject,
  writeOwnField,
} from "../../src/shared/object.ts";
import {
  deduplicateLiterals,
  formatLiteral,
  isImmutablePrimitive,
  isPrimitiveLiteral,
} from "../../src/shared/value.ts";

describe("shared utilities", () => {
  test("object 工具准确判定跨上下文纯对象并安全深拷贝冻结自有数据属性", () => {
    expect(isObject({})).toBe(true);
    expect(isObject([])).toBe(false);
    expect(isObject(null)).toBe(false);

    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject(Object.create(null))).toBe(true);
    expect(isPlainObject(runInNewContext("({ a: 1 })"))).toBe(true);
    expect(isPlainObject(new Date())).toBe(false);
    expect(isObjectPrototype(Object.prototype)).toBe(true);
    expect(isObjectPrototype(runInNewContext("Object.prototype") as object)).toBe(true);

    const target: Record<string, unknown> = {};
    writeOwnField(target, "__proto__", "safe");
    expect(Object.getPrototypeOf(target)).toBe(Object.prototype);
    expect(Object.hasOwn(target, "__proto__")).toBe(true);
    expect(target["__proto__"]).toBe("safe");

    const nestedMutable = { nested: { list: [1, 2] }, ["__proto__"]: { injected: true } };
    const frozenClone = cloneAndDeepFreeze(nestedMutable);
    expect(Object.isFrozen(nestedMutable)).toBe(false);
    expect(Object.isFrozen(frozenClone)).toBe(true);
    expect(Object.isFrozen(frozenClone.nested)).toBe(true);
    expect(Object.isFrozen(frozenClone.nested.list)).toBe(true);
    expect(isPlainObject(frozenClone)).toBe(true);
    expect(Object.hasOwn(frozenClone, "__proto__")).toBe(true);
    expect((frozenClone as Record<string, unknown>).injected).toBeUndefined();
  });

  test("value 工具仅放行有限原始字面量、归一 -0 并识别不可变原始默认值", () => {
    expect(isPrimitiveLiteral("a")).toBe(true);
    expect(isPrimitiveLiteral(0)).toBe(true);
    expect(isPrimitiveLiteral(-0)).toBe(true);
    expect(isPrimitiveLiteral(false)).toBe(true);
    expect(isPrimitiveLiteral(null)).toBe(true);
    expect(isPrimitiveLiteral(undefined)).toBe(false);
    expect(isPrimitiveLiteral(Number.NaN)).toBe(false);
    expect(isPrimitiveLiteral(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isPrimitiveLiteral(Number.NEGATIVE_INFINITY)).toBe(false);
    expect(isPrimitiveLiteral(1n)).toBe(false);
    expect(isPrimitiveLiteral({})).toBe(false);

    expect(isImmutablePrimitive(0n)).toBe(true);
    expect(isImmutablePrimitive(null)).toBe(true);
    expect(isImmutablePrimitive(undefined)).toBe(true);
    expect(isImmutablePrimitive("ok")).toBe(true);
    expect(isImmutablePrimitive({})).toBe(false);
    expect(isImmutablePrimitive([])).toBe(false);
    expect(isImmutablePrimitive(() => 1)).toBe(false);

    const deduped = deduplicateLiterals([-0, "a"], [0, "a", "ok"]);
    expect(Object.isFrozen(deduped)).toBe(true);
    expect(deduped).toEqual([0, "a", "ok"]);
    expect(Object.is(deduped[0], 0)).toBe(true);

    expect(formatLiteral("text")).toBe('"text"');
    expect(formatLiteral(-0)).toBe("0");
    expect(formatLiteral(0)).toBe("0");
    expect(formatLiteral(null)).toBe("null");
  });
});
