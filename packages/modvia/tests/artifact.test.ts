import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as modviaEntry from "modvia";
import {
  Alias,
  arrayOf,
  bigint,
  boolean,
  Codec,
  Field,
  int,
  isoDateTime,
  literal,
  Model,
  number,
  recordOf,
  string,
  tupleOf,
  unknown,
  ValidationError,
  type InferData,
  type InferDTO,
} from "modvia";
import * as codecEntry from "modvia/codec";
import * as formatsEntry from "modvia/formats";
import { email, jsonOf, uuid } from "modvia/formats";
import { describe, expect, expectTypeOf, test } from "vite-plus/test";

// 通过包出口消费打包产物（modvia → dist/index.js，modvia/codec → dist/codec.js，modvia/formats → dist/formats.js），
// 必须在工作区构建之后运行（vp run ready 已按 构建 → 检查 → 测试 排序）。

const Department = Model.define({
  fields: {
    id: string(),
    name: string().trim().nonEmpty(),
  },
});

const MemberModel = Model.define({
  fields: {
    id: string(),
    name: string().trim().nonEmpty(),
    role: literal("admin", "manager", "member"),
    joinedAt: isoDateTime().alias("joined_at"),
    department: Department,
  },
});

type MemberData = InferData<typeof MemberModel>;
type MemberDTO = InferDTO<typeof MemberModel>;

class Member {
  declare readonly id: string;
  declare readonly name: string;
  declare readonly role: "admin" | "manager" | "member";
  declare readonly joinedAt: Date;
  declare readonly department: MemberData["department"];

  constructor(data: MemberData) {
    Object.assign(this, data);
  }

  get title(): string {
    return `${this.name} · ${this.department.name}`;
  }
}

const MemberEntity = MemberModel.withFactory((data) => new Member(data));
const Members = arrayOf(MemberEntity);

const dtoList = [
  {
    id: "m-1",
    name: "  林舟  ",
    role: "manager",
    joined_at: "2026-11-09T02:00:00+02:00",
    department: { id: "d-1", name: "  研发部  ", extra: "ignored" },
    extra: "ignored",
  },
];

describe("packaged artifacts (modvia, modvia/codec & modvia/formats)", () => {
  test("各包入口与主体命名空间精确暴露公开运行时导出集并共享同一内核引用", () => {
    expect(Codec).toBe(codecEntry.Codec);
    expect(Field).toBe(codecEntry.Field);
    expect(ValidationError).toBe(codecEntry.ValidationError);

    expect(Object.keys(codecEntry).sort()).toStrictEqual(["Codec", "Field", "ValidationError"]);
    expect(Object.keys(modviaEntry).sort()).toStrictEqual([
      "Alias",
      "Codec",
      "Field",
      "Model",
      "ValidationError",
      "arrayOf",
      "bigint",
      "boolean",
      "int",
      "isoDateTime",
      "literal",
      "number",
      "recordOf",
      "string",
      "tupleOf",
      "unknown",
    ]);
    expect(Object.keys(formatsEntry).sort()).toStrictEqual([
      "email",
      "ipv4",
      "ipv6",
      "isoDate",
      "isoTime",
      "jsonOf",
      "jsonString",
      "url",
      "uuid",
    ]);

    expect(Object.keys(Codec).sort()).toStrictEqual([
      "define",
      "extendStandard",
      "inspect",
      "lazy",
      "pipe",
      "union",
    ]);
    expect(Object.keys(Field).sort()).toStrictEqual(["is"]);
    expect(Object.keys(Model).sort()).toStrictEqual(["define", "union"]);
    expect(Object.keys(Alias).sort()).toStrictEqual(["define", "kebabCase", "snakeCase"]);

    const positiveMap = recordOf(
      int()
        .refine((n) => n > 0, "number.positive", "Expected > 0")
        .brand<"PositiveInt">(),
    );
    expect(positiveMap.decode({ a: 1 })).toStrictEqual({ a: 1 });
    expect(positiveMap.safeDecode({ a: 0 }).ok).toBe(false);
    expect(positiveMap.safeDecode({ a: 1.5 }).ok).toBe(false);

    const pair = tupleOf(
      string()
        .trim()
        .normalize((s) => s.toLowerCase()),
      unknown(),
    );
    expect(pair.decode(["  OK ", { raw: 1 }])).toStrictEqual(["ok", { raw: 1 }]);

    const nums = arrayOf(number().or("auto", null));
    expect(nums.safeDecode([1, "auto", null])).toStrictEqual({
      ok: true,
      value: [1, "auto", null],
    });

    const Cents = Codec.define({
      state: { min: 0 },
      decode(raw, ctx) {
        if (typeof raw !== "string" || !/^-?\d+$/.test(raw)) {
          return ctx.fail("money.invalid", "Invalid cents");
        }
        const n = Number(raw);
        if (n < ctx.state.min) return ctx.fail("money.min", "Below min");
        return n;
      },
      encode(val, ctx) {
        if (typeof val !== "number" || !Number.isSafeInteger(val) || val < ctx.state.min) {
          return ctx.fail("money.min", "Invalid cents");
        }
        return String(val);
      },
      methods: {
        min: (min: number) => ({ min }),
      },
    });
    expect(Cents.min(100).decode("250")).toBe(250);
    expect(Cents.min(100).safeDecode("50").ok).toBe(false);

    const AccountJson = jsonOf(
      Model.define({
        alias: Alias.snakeCase,
        fields: {
          accountId: uuid(),
          contactEmail: email().trim().lowercase(),
          port: int().min(1).max(65535).fromString(),
          ratio: number().nonNegative().max(1).fromString(),
          enabled: boolean().fromString(),
          quotaBytes: bigint().positive().fromString(),
        },
      })
        .describe("Account wire payload")
        .strict(),
    );
    const account = AccountJson.decode(
      '{"account_id":"550E8400-E29B-41D4-A716-446655440000","contact_email":" Ops@Example.com ","port":"8080","ratio":"0.5","enabled":"TRUE","quota_bytes":"9007199254740993"}',
    );
    expect(account).toStrictEqual({
      accountId: "550e8400-e29b-41d4-a716-446655440000",
      contactEmail: "ops@example.com",
      port: 8080,
      ratio: 0.5,
      enabled: true,
      quotaBytes: 9007199254740993n,
    });
    expect(JSON.parse(AccountJson.encode(account))).toStrictEqual({
      account_id: "550e8400-e29b-41d4-a716-446655440000",
      contact_email: "ops@example.com",
      port: "8080",
      ratio: "0.5",
      enabled: "true",
      quota_bytes: "9007199254740993",
    });
  });

  test("从包入口组合可选日期数组并编码工厂实例的公开字段", () => {
    const Schedule = Model.define({
      fields: { dates: arrayOf(isoDateTime().nullable()).optional().alias("event_dates") },
    });
    expectTypeOf<InferData<typeof Schedule>>().toEqualTypeOf<{
      readonly dates?: (Date | null)[] | undefined;
    }>();
    expectTypeOf<InferDTO<typeof Schedule>>().toEqualTypeOf<{
      event_dates?: (string | null)[] | undefined;
    }>();

    class Calendar {
      #dates: (Date | null)[];
      constructor(data: InferData<typeof Schedule>) {
        this.#dates = data.dates ?? [];
      }
      get dates() {
        return this.#dates;
      }
    }

    const Calendars = Schedule.withFactory((data) => new Calendar(data));
    const dto = { event_dates: ["2026-11-09T00:00:00.000Z", "+010000-01-01T00:00:00.000Z", null] };
    expect(Calendars.encode(Calendars.decode(dto))).toStrictEqual(dto);
    expect(Schedule.encode(Schedule.decode({}))).toStrictEqual({});
    expect(Schedule.encode(Schedule.decode({ event_dates: undefined }))).toStrictEqual({});
    expect(Calendars.encode(Calendars.decode({}))).toStrictEqual({ event_dates: [] });

    const MemberSummary = MemberEntity.pick("id", "joinedAt");
    expect(
      MemberSummary.encode(
        MemberSummary.decode({ id: "m-1", joined_at: "2026-11-09T00:00:00.000Z" }),
      ),
    ).toStrictEqual({
      id: "m-1",
      joined_at: "2026-11-09T00:00:00.000Z",
    });

    const TextEvent = Model.define({ fields: { type: literal("text"), message: string() } });
    const SystemEvent = Model.define({
      fields: { type: literal("system"), code: number() },
    });
    const EventCodec = Model.union("type", [TextEvent, SystemEvent]);
    expect(EventCodec.encode(EventCodec.decode({ type: "system", code: 200 }))).toStrictEqual({
      type: "system",
      code: 200,
    });

    const Config = Model.define({
      alias: Alias.snakeCase,
      fields: {
        maxRetries: int().default(3),
        serviceUrl: string(),
      },
    });
    expect(Config.encode(Config.decode({ service_url: "https://api.example.com" }))).toStrictEqual({
      max_retries: 3,
      service_url: "https://api.example.com",
    });
    expect(Config.partial().decode({})).toStrictEqual({});
  });

  test("通过 dist 完成完整实例往返与 Standard Schema 校验", () => {
    const members = Members.parse(dtoList);
    expect(members).toHaveLength(1);

    const member = members[0];
    expect(member).toBeInstanceOf(Member);
    expect(member.title).toBe("林舟 · 研发部");
    expect({
      id: member.id,
      name: member.name,
      role: member.role,
      joinedAt: member.joinedAt,
      department: member.department,
    }).toEqual({
      id: "m-1",
      name: "林舟",
      role: "manager",
      joinedAt: new Date("2026-11-09T00:00:00.000Z"),
      department: { id: "d-1", name: "研发部" },
    } satisfies MemberData);

    const encoded: MemberDTO[] = Members.encode(members);
    expect(encoded).toEqual([
      {
        id: "m-1",
        name: "林舟",
        role: "manager",
        joined_at: "2026-11-09T00:00:00.000Z",
        department: { id: "d-1", name: "研发部" },
      },
    ]);
    expect(Members.decode(encoded)).toHaveLength(1);
    expect(Members.dump(members)).toEqual(encoded);

    expect(Members["~standard"].validate(dtoList)).toMatchObject({
      value: [expect.any(Member)],
    });
  });

  test("从打包产物聚合多字段校验错误", () => {
    let caught: unknown;
    try {
      MemberModel.parse({
        id: "m-2",
        name: " ",
        role: "owner",
        joined_at: "2026-02-30T00:00:00Z",
        department: [],
      });
    } catch (error) {
      caught = error;
    }

    if (!ValidationError.is(caught)) throw new Error("Expected ValidationError");
    expect(caught.issues.map((issue) => issue.code)).toEqual([
      "string.min_length",
      "literal.no_match",
      "format.iso_datetime",
      "type.object",
    ]);
  });

  test("下游开启 declaration + exactOptionalPropertyTypes 导出推断定义时不触发 TS2883 或不可移植命名", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "modvia-decl-emit-"));
    try {
      const nodeModulesDir = join(tempDir, "node_modules");
      mkdirSync(nodeModulesDir, { recursive: true });
      symlinkSync(resolve(import.meta.dirname, ".."), join(nodeModulesDir, "modvia"), "dir");
      writeFileSync(join(tempDir, "package.json"), '{"type":"module"}', "utf8");
      const modviaOnlyFile = join(tempDir, "modvia-only.ts");
      const codecOnlyFile = join(tempDir, "codec-only.ts");
      const formatsOnlyFile = join(tempDir, "formats-only.ts");
      const subpathsFile = join(tempDir, "subpaths.ts");

      writeFileSync(
        modviaOnlyFile,
        `import {
  Alias,
  arrayOf,
  bigint,
  boolean,
  Codec,
  int,
  isoDateTime,
  literal,
  Model,
  number,
  recordOf,
  string,
  tupleOf,
  unknown,
} from "modvia";

export const Trimmed = string().trim().nonEmpty();
export const OptionalSlot = string().optional();
export const Port = int().min(1).max(65535).fromString();
export const Ratio = number().nonNegative().max(1);
export const Quota = bigint().positive().fromString();
export const Flag = boolean().fromString();
export const Role = literal("admin", "member");
export const AnyPayload = unknown();
export const Timestamp = isoDateTime();
export const UserId = string().brand<"UserId">();
export const Tags = arrayOf(string()).nonEmpty();
export const Pair = tupleOf(string(), int());
export const Dict = recordOf(string(), number());

export const User = Model.define({
  alias: Alias.snakeCase,
  fields: {
    userId: UserId,
    nickname: OptionalSlot,
    retries: int().default(3),
  },
});

export const ExtendedUser = User.extend({
  bio: string().nullable(),
});

export const EventUnion = Model.union("kind", [
  Model.define({ fields: { kind: literal("a"), v: string() } }),
  Model.define({ fields: { kind: literal("b"), n: int() } }),
]);

export const Cents = Codec.define({
  state: { min: 0 },
  decode: (raw, ctx) => (typeof raw === "string" ? Number(raw) : ctx.fail("money.invalid", "bad")),
  encode: (val) => String(val),
  methods: {
    min: (min: number) => ({ min }),
  },
});

export const MinCents = Cents.min(100);
`,
        "utf8",
      );

      writeFileSync(
        codecOnlyFile,
        `import { Codec } from "modvia/codec";

export const CustomHex = Codec.define<number, string>({
  decode: (s, ctx) =>
    typeof s === "string" && /^[0-9a-f]+$/i.test(s)
      ? Number.parseInt(s, 16)
      : ctx.fail("hex.invalid", "bad"),
  encode: (n, ctx) => (typeof n === "number" ? n.toString(16) : ctx.fail("hex.invalid", "bad")),
});
export const ExtendedHex = Codec.extendStandard(CustomHex, { customMeta: true });
`,
        "utf8",
      );

      writeFileSync(
        formatsOnlyFile,
        `import { email, ipv4, ipv6, isoDate, isoTime, jsonString, url, uuid } from "modvia/formats";

export const Id = uuid();
export const Contact = email().trim().lowercase();
export const Endpoint = url().https();
export const HostV4 = ipv4();
export const HostV6 = ipv6();
export const BirthDate = isoDate();
export const AlarmTime = isoTime();
export const RawJson = jsonString();
`,
        "utf8",
      );

      writeFileSync(
        subpathsFile,
        `import { Model } from "modvia";
import { Codec } from "modvia/codec";
import { email, jsonOf, uuid } from "modvia/formats";

export const Id = uuid();
export const Contact = email().trim().lowercase();
export const WireUser = jsonOf(Model.define({ fields: { id: Id, contact: Contact } }));
export const WrappedWire = Codec.extendStandard(WireUser, { schemaVersion: 1 });
`,
        "utf8",
      );

      const tscBin = resolve(import.meta.dirname, "../node_modules/.bin/tsc");
      const baseFlags = [
        "--ignoreConfig",
        "--strict",
        "--declaration",
        "--emitDeclarationOnly",
        "--exactOptionalPropertyTypes",
        "--module",
        "NodeNext",
        "--moduleResolution",
        "NodeNext",
        "--target",
        "ES2023",
        "--rootDir",
        tempDir,
      ];
      for (const [idx, files] of [
        [modviaOnlyFile],
        [codecOnlyFile],
        [formatsOnlyFile],
        [modviaOnlyFile, codecOnlyFile, formatsOnlyFile, subpathsFile],
      ].entries()) {
        execFileSync(tscBin, [...baseFlags, "--outDir", join(tempDir, `out-${idx}`), ...files], {
          encoding: "utf8",
        });
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
