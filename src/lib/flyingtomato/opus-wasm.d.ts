declare module "opusscript/build/opusscript_native_wasm.js" {
  const factory: (options?: { wasmBinary?: ArrayBuffer }) => {
    OpusScriptHandler: {
      new (rate: number, channels: number, application: number): {
        _encode(input: number, bytes: number, output: number, frameSize: number): number;
        _decode(input: number, bytes: number, output: number): number;
        _encoder_ctl(ctl: number, arg: number): number;
      };
      destroy_handler(handler: unknown): void;
    };
    _malloc(size: number): number;
    _free(ptr: number): void;
    HEAPU8: Uint8Array;
    HEAPU16: Uint16Array;
  };
  export default factory;
}
