import type { Codec } from "../codec/core/namespace.ts";
import type { StandardCodec } from "../codec/core/types.ts";
import type { Alias, AliasKind, ApplyAlias, NormalizeFieldKeys } from "./core/alias.ts";
import { defineModelImpl } from "./core/define.ts";
import type {
  DTOShape,
  DataShape,
  FieldRecord,
  MergeFields,
  PartialFields,
  SimplifyObject,
  ValidFactoryOutput,
} from "./core/types.ts";
import { taggedUnion } from "./operators/tagged-union.ts";

export declare const modelBrand: unique symbol;

/** 模型实例方法接收者协议：确保 pick / strict 等模型专属方法不能通过 .call() 绑定到普通标量 Codec */
type ModelReceiver = StandardCodec & { readonly fields: FieldRecord };

/** 从声明字段构造业务对象，并将业务输出编码回外部 DTO */
export interface Model<
  Data,
  DTO,
  Out extends Data = Data,
  Fields extends FieldRecord = Record<never, never>,
  Kind extends AliasKind | undefined = undefined,
> extends Codec<Out, DTO> {
  readonly [modelBrand]?:
    | {
        readonly data: Data;
        readonly dto: DTO;
        readonly out: Out;
      }
    | undefined;
  /** 模型声明的只读字段描述符表 */
  readonly fields: Readonly<Fields>;
  /** 挑选指定字段派生子模型，保留原字段的外部别名、缺省规则与模型级 alias 策略 */
  pick<const Key extends Exclude<keyof Fields, symbol>>(
    this: ModelReceiver,
    ...keys: readonly Key[]
  ): ModelOf<Pick<Fields, Key>, Kind>;
  /** 剔除指定字段派生子模型，保留其余字段的外部别名、缺省规则与模型级 alias 策略 */
  omit<const Key extends Exclude<keyof Fields, symbol>>(
    this: ModelReceiver,
    ...keys: readonly Key[]
  ): ModelOf<Omit<Fields, Key>, Kind>;
  /** 将全部字段转为可选键派生新模型（保留外部别名与模型级 alias 策略，移除创建期缺键默认值） */
  partial(this: ModelReceiver): ModelOf<PartialFields<Fields>, Kind>;
  /** 将指定字段转为可选键派生新模型（保留外部别名与模型级 alias 策略，移除创建期缺键默认值） */
  partial<const Key extends Exclude<keyof Fields, symbol>>(
    this: ModelReceiver,
    ...keys: readonly [Key, ...Key[]]
  ): ModelOf<PartialFields<Fields, Key>, Kind>;
  /** 追加或覆写字段派生新模型（未显式声明 .alias() 的新字段自动继承父模型级 alias 策略） */
  extend<const Extra extends FieldRecord>(
    this: ModelReceiver,
    fields: Extra,
  ): ModelOf<MergeFields<Fields, ApplyAlias<Extra, Kind>>, Kind>;
  /** 派生严格对象模型：解码遇到未声明的可枚举自有属性时报告 object.unknown_key 错误 */
  strict(this: ModelReceiver): Model<Data, DTO, Out, Fields, Kind>;
  /** 为当前模型附加静态文档说明文本 */
  describe(this: StandardCodec, description: string): Model<Data, DTO, Out, Fields, Kind>;
  /** 用新工厂替换实例构造步骤，工厂接收完整校验后的基础字段数据并返回非数组业务对象 */
  withFactory<Next extends Data>(
    this: ModelReceiver,
    factory: (data: Data) => ValidFactoryOutput<Data, Next>,
  ): Model<Data, DTO, Next, Fields, Kind>;
}

export type ModelOf<
  Fields extends FieldRecord,
  Kind extends AliasKind | undefined = undefined,
> = Model<
  SimplifyObject<DataShape<Fields>>,
  SimplifyObject<DTOShape<Fields>>,
  SimplifyObject<DataShape<Fields>>,
  Fields,
  Kind
>;

export type InferData<M> = M extends {
  readonly [modelBrand]?: { readonly data: infer Data } | undefined;
}
  ? Data
  : never;

export type InferDTO<M> = M extends {
  readonly [modelBrand]?: { readonly dto: infer DTO } | undefined;
}
  ? DTO
  : never;

export type InferModel<M> = M extends {
  readonly [modelBrand]?: { readonly out: infer Out } | undefined;
}
  ? Out
  : never;

interface DefineModelFn {
  /** 声明对象字段契约并应用统一字段外部键别名策略（显式 .alias() 优先于模型级 alias，且由 .extend() 自动继承） */
  <const Fields extends FieldRecord, Kind extends AliasKind>(options: {
    readonly fields: Fields;
    readonly alias: Alias<Kind>;
  }): ModelOf<ApplyAlias<Fields, Kind>, Kind>;
  /** 声明对象字段契约，统一完成双向编解码、结构派生与静态类型推导 */
  <const Fields extends FieldRecord>(options: {
    readonly fields: Fields;
  }): ModelOf<NormalizeFieldKeys<Fields>, undefined>;
}

/** 领域对象模型定义与多态联合命名空间（与 Model 接口原地声明合并） */
export const Model = Object.freeze({
  define: defineModelImpl as DefineModelFn,
  union: taggedUnion,
});
