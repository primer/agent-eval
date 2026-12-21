export type CliOutput = {exitCode: number; stdout: string; stderr: string}
/** Arguments exclude the executable name. Does not exit the embedding process. */
export declare function run(args: Array<string>): Promise<CliOutput>
