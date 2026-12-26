export declare class Collection<T> {
  findOne(filter: Partial<T>): Promise<T | null>
}
export declare class Db {
  collection<T>(name: string): Collection<T>
}
