// Passkey replacement in private .torrent files (REPLACE_PASSKEY setting).
//
// A .torrent file is bencoded: strings are written "<length>:<bytes>". The passkey is replaced in the
// tracker URLs (announce, announce-list ...) and each length is updated. The "info" dictionary is copied
// unchanged, so the info hash stays the same.

const COLON = 0x3a;

/**
 * @param {Buffer|Uint8Array|ArrayBuffer} torrent .torrent file
 * @param {RegExp} pattern passkey of the server owner (global regex)
 * @param {string} passkey passkey of the user
 * @returns {Buffer}
 */
export function replacePasskey(torrent, pattern, passkey){
  const input = Buffer.from(torrent instanceof ArrayBuffer ? new Uint8Array(torrent) : torrent);
  const output = [];
  let pos = 0;

  const fail = (message) => { throw new Error(`Invalid torrent file: ${message}`); };

  const readString = () => {
    const colon = input.indexOf(COLON, pos);
    if(colon < 0)fail('string without length');
    const length = parseInt(input.toString('latin1', pos, colon));
    if(!(length >= 0) || colon + 1 + length > input.length)fail('bad string length');
    const start = colon + 1;
    pos = start + length;
    return input.subarray(start, pos);
  };

  // Copies a value, replacing the passkey in its strings (unless `raw`)
  const copyValue = (raw) => {
    const start = pos;
    const type = input[pos];
    if(type === undefined)fail('unexpected end');
    if(type === 0x69){ // i<number>e
      const end = input.indexOf(0x65, pos);
      if(end < 0)fail('number without end');
      pos = end + 1;
      output.push(input.subarray(start, pos));
    }else if(type === 0x6c || type === 0x64){ // list or dictionary
      const isDict = type === 0x64;
      output.push(input.subarray(pos, pos + 1));
      pos++;
      while(input[pos] !== 0x65){
        if(pos >= input.length)fail('unexpected end');
        if(isDict){
          const key = readString();
          output.push(Buffer.from(`${key.length}:`, 'latin1'), key);
          copyValue(raw || key.toString('latin1') === 'info');
        }else{
          copyValue(raw);
        }
      }
      output.push(input.subarray(pos, pos + 1));
      pos++;
    }else if(type >= 0x30 && type <= 0x39){
      const value = readString();
      if(raw){
        output.push(input.subarray(start, pos));
      }else{
        const replaced = Buffer.from(value.toString('latin1').replace(pattern, () => passkey), 'latin1');
        output.push(Buffer.from(`${replaced.length}:`, 'latin1'), replaced);
      }
    }else{
      fail(`unknown type at ${pos}`);
    }
  };

  copyValue(false);
  return Buffer.concat(output);
}
