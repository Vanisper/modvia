import fc from "fast-check";
import { describe, expect, test } from "vite-plus/test";
import {
  email,
  ipv4,
  ipv6,
  isoDate,
  isoTime,
  jsonOf,
  jsonString,
  url,
  uuid,
  type JsonValue,
} from "../../src/formats.ts";
import {
  Alias,
  arrayOf,
  bigint,
  boolean,
  int,
  isoDateTime,
  literal,
  Model,
  number,
  recordOf,
  string,
  tupleOf,
  type Codec,
} from "../../src/index.ts";

/**
 * 验证三段式受限双向收敛律：
 * 1. 出口闭环律：encode(t) 成功产出的 e 必须能被 decode(e) 成功解码
 * 2. 规范像集往返律：对解码输出 t_canon = decode(e)，满足 decode(encode(t_canon)) ≡_T t_canon
 * 3. 编码单步归一律：对任意合法（含未归一化）输入 t，满足 encode(decode(encode(t))) ≡_E encode(t)
 */
function assertThreeStageConvergence<T, E>(
  codec: Codec<T, E>,
  domainCandidates: fc.Arbitrary<unknown>,
  wireCandidates: fc.Arbitrary<unknown>,
  equalsDomain: (left: T, right: T) => boolean = Object.is,
): void {
  fc.assert(
    fc.property(domainCandidates, (candidate) => {
      const encoded = codec.safeDump(candidate);
      if (!encoded.ok) return;
      // 定律 1：出口闭环可解码
      const decoded = codec.safeDecode(encoded.value);
      expect(decoded.ok).toBe(true);
      if (!decoded.ok) return;
      // 定律 3：编码单步归一律 encode(decode(encode(t))) ≡_E encode(t)
      const reEncoded = codec.encode(decoded.value);
      expect(reEncoded).toStrictEqual(encoded.value);
      // 定律 2：规范像集往返律 decode(encode(t_canon)) ≡_T t_canon
      expect(equalsDomain(codec.decode(reEncoded), decoded.value)).toBe(true);
    }),
  );

  fc.assert(
    fc.property(wireCandidates, (wire) => {
      const decoded = codec.safeParse(wire);
      if (!decoded.ok) return;
      const encoded = codec.encode(decoded.value);
      expect(equalsDomain(codec.decode(encoded), decoded.value)).toBe(true);
      expect(codec.encode(codec.decode(encoded))).toStrictEqual(encoded);
    }),
  );
}

const deepEqual = <T>(left: T, right: T): boolean => {
  try {
    expect(left).toStrictEqual(right);
    return true;
  } catch {
    return false;
  }
};

const sameInstant = (left: Date, right: Date): boolean => left.getTime() === right.getTime();
const validDate = fc.date({ noInvalidDate: true });
const finiteDoubleWithNegZero = fc.oneof(
  fc.constant(-0),
  fc.constant(0),
  fc.double({ noNaN: true, noDefaultInfinity: true }),
);
const safeIntWithNegZero = fc.oneof(fc.constant(-0), fc.maxSafeInteger());

describe("三段式受限双向收敛律（属性测试）", () => {
  test("原始标量在含 -0 与非规范输入的对抗样本下严格满足三段式收敛律", () => {
    assertThreeStageConvergence(int(), safeIntWithNegZero, safeIntWithNegZero);
    assertThreeStageConvergence(
      int().fromString(),
      safeIntWithNegZero,
      fc.oneof(fc.constant("-0"), fc.stringMatching(/^[+-]?\d{1,17}$/)),
    );
    assertThreeStageConvergence(number(), finiteDoubleWithNegZero, finiteDoubleWithNegZero);
    assertThreeStageConvergence(
      number().fromString(),
      finiteDoubleWithNegZero,
      fc.oneof(
        fc.constant("-0"),
        fc.constant("-0.00"),
        fc.stringMatching(/^[+-]?\d{1,12}(?:\.\d{1,8})?(?:[eE][+-]?\d{1,3})?$/),
      ),
    );
    assertThreeStageConvergence(
      bigint().fromString(),
      fc.bigInt(),
      fc.stringMatching(/^[+-]?\d{1,40}$/),
    );
    assertThreeStageConvergence(
      boolean().fromString(),
      fc.boolean(),
      fc.constantFrom("true", "TRUE", "False", "fAlSe", "yes"),
    );
    assertThreeStageConvergence(
      boolean().fromString().caseSensitive().tokens(["Yes", "1"], ["yes", "0"]),
      fc.boolean(),
      fc.constantFrom("Yes", "1", "yes", "0", "YES"),
    );
    assertThreeStageConvergence(
      isoDateTime(),
      validDate,
      validDate.chain((date) =>
        fc
          .constantFrom("Z", "+00:00", "-23:59", "+05:30")
          .map((zone) => date.toISOString().replace("Z", zone)),
      ),
      sameInstant,
    );
  });

  test("同类型规范化、精化链路与全部 modvia/formats 在未归一输入下严格满足三段式收敛律", () => {
    const Slug = string()
      .trim()
      .normalize((value) => value.toLowerCase())
      .refine((value) => value.length >= 2, "slug.short", "too short");
    const paddedStrings = fc
      .tuple(fc.constantFrom("", "  ", "\t"), fc.string(), fc.constantFrom("", " ", "\n"))
      .map(([l, mid, r]) => `${l}${mid}${r}`);
    assertThreeStageConvergence(Slug, paddedStrings, paddedStrings);

    const mixedCaseUuid = fc
      .tuple(fc.uuid(), fc.boolean())
      .map(([u, upper]) => (upper ? u.toUpperCase() : u));
    assertThreeStageConvergence(uuid(), mixedCaseUuid, mixedCaseUuid);

    const emailGen = fc
      .tuple(
        fc.constantFrom("", "  "),
        fc.stringMatching(/^[a-zA-Z0-9]{1,10}$/),
        fc.stringMatching(/^[a-zA-Z0-9]{1,10}$/),
        fc.constantFrom("com", "dev", "xn--fiqs8s"),
        fc.constantFrom("", " "),
      )
      .map(([l, user, host, tld, r]) => `${l}${user}@${host}.${tld}${r}`);
    assertThreeStageConvergence(email().trim().lowercase(), emailGen, emailGen);

    const urlGen = fc
      .tuple(
        fc.constantFrom("https://", "http://", "javascript:"),
        fc.stringMatching(/^[a-z0-9-]{1,12}$/),
        fc.constantFrom(".com", ".dev/a/b?x=1"),
      )
      .map(([scheme, host, tail]) => `${scheme}${host}${tail}`);
    assertThreeStageConvergence(url().https(), urlGen, urlGen);

    assertThreeStageConvergence(ipv4(), fc.ipV4(), fc.ipV4());
    assertThreeStageConvergence(ipv6(), fc.ipV6(), fc.ipV6());

    const dateGen = fc
      .tuple(
        fc.integer({ min: 1970, max: 2100 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 31 }),
      )
      .map(
        ([y, m, d]) =>
          `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`,
      );
    assertThreeStageConvergence(isoDate(), dateGen, dateGen);

    const timeGen = fc
      .tuple(
        fc.integer({ min: 0, max: 24 }),
        fc.integer({ min: 0, max: 59 }),
        fc.integer({ min: 0, max: 59 }),
      )
      .map(
        ([h, m, s]) =>
          `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`,
      );
    assertThreeStageConvergence(isoTime(), timeGen, timeGen);

    const jsonTreeArb: fc.Arbitrary<JsonValue> = fc.letrec((tie) => ({
      tree: fc.oneof(
        { depthSize: "small" },
        fc.string(),
        finiteDoubleWithNegZero,
        fc.boolean(),
        fc.constant(null),
        fc.array(tie("tree") as fc.Arbitrary<JsonValue>, { maxLength: 4 }),
        fc.dictionary(fc.string({ maxLength: 6 }), tie("tree") as fc.Arbitrary<JsonValue>, {
          maxKeys: 4,
          noNullPrototype: true,
        }),
      ),
    })).tree;
    assertThreeStageConvergence(
      jsonString(),
      jsonTreeArb,
      jsonTreeArb.map((v) => JSON.stringify(v)),
      deepEqual,
    );
  });

  test("容器、含默认值的模型、多态联合与 jsonOf 管道严格满足三段式收敛律", () => {
    const Account = Model.define({
      alias: Alias.snakeCase,
      fields: {
        accountId: string().trim().nonEmpty(),
        balanceCents: int().fromString().default(0),
        handle: string().trim().nonEmpty().default("  default_user  "),
        tags: arrayOf(string()).default(() => []),
        note: string().trim().optional(),
        status: literal("active", "archived"),
      },
    });

    const accountDomainCandidates = fc.record(
      {
        accountId: fc.oneof(fc.constant("  "), fc.string({ minLength: 1, maxLength: 12 })),
        balanceCents: safeIntWithNegZero,
        handle: fc.string({ minLength: 1, maxLength: 12 }),
        tags: fc.array(fc.string({ maxLength: 8 }), { maxLength: 4 }),
        note: fc.oneof(fc.constant(undefined), fc.string({ maxLength: 10 })),
        status: fc.constantFrom("active" as const, "archived" as const),
      },
      {
        requiredKeys: ["accountId", "balanceCents", "handle", "tags", "status"],
        noNullPrototype: true,
      },
    );

    const accountWireCandidates = fc.record(
      {
        account_id: fc.string({ minLength: 1, maxLength: 12 }),
        balance_cents: fc.oneof(fc.constant(undefined), fc.stringMatching(/^-?\d{1,8}$/)),
        handle: fc.oneof(fc.constant(undefined), fc.string({ minLength: 1, maxLength: 12 })),
        tags: fc.oneof(
          fc.constant(undefined),
          fc.array(fc.string({ maxLength: 8 }), { maxLength: 4 }),
        ),
        note: fc.oneof(fc.constant(undefined), fc.string({ maxLength: 10 })),
        status: fc.constantFrom("active" as const, "archived" as const),
      },
      { requiredKeys: ["account_id", "status"], noNullPrototype: true },
    );

    assertThreeStageConvergence(Account, accountDomainCandidates, accountWireCandidates, deepEqual);
    assertThreeStageConvergence(
      jsonOf(Account),
      accountDomainCandidates,
      accountWireCandidates.map((dto) => JSON.stringify(dto)),
      deepEqual,
    );

    assertThreeStageConvergence(
      tupleOf(string(), isoDateTime().nullable()),
      fc.tuple(fc.string(), fc.option(validDate, { nil: null })),
      fc.tuple(
        fc.string(),
        fc.option(
          validDate.map((d) => d.toISOString()),
          { nil: null },
        ),
      ),
      (left, right) =>
        left[0] === right[0] &&
        (left[1] === null || right[1] === null
          ? left[1] === right[1]
          : sameInstant(left[1], right[1])),
    );

    assertThreeStageConvergence(
      recordOf(int()),
      fc.dictionary(fc.string(), safeIntWithNegZero, { noNullPrototype: true }),
      fc.dictionary(fc.string(), safeIntWithNegZero, { noNullPrototype: true }),
      deepEqual,
    );

    const Event = Model.union("kind", [
      Model.define({ fields: { kind: literal("circle").alias("type"), radius: number() } }),
      Model.define({ fields: { kind: literal("square").alias("type"), side: int() } }),
    ]);
    const eventDomain = fc.oneof(
      fc.record(
        { kind: fc.constant("circle" as const), radius: finiteDoubleWithNegZero },
        { noNullPrototype: true },
      ),
      fc.record(
        { kind: fc.constant("square" as const), side: safeIntWithNegZero },
        { noNullPrototype: true },
      ),
    );
    const eventWire = fc.oneof(
      fc.record(
        { type: fc.constant("circle" as const), radius: finiteDoubleWithNegZero },
        { noNullPrototype: true },
      ),
      fc.record(
        { type: fc.constant("square" as const), side: safeIntWithNegZero },
        { noNullPrototype: true },
      ),
    );
    assertThreeStageConvergence(Event, eventDomain, eventWire, deepEqual);
  });
});
