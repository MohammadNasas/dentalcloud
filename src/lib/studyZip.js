// ZIP (store, streaming data descriptors). No entire-study in-memory buffer.
const table=Uint32Array.from({length:256},(_,n)=>{let c=n;for(let k=0;k<8;k++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;return c>>>0})
function crc(bytes,previous=0xffffffff){let c=previous;for(const byte of bytes)c=table[(c^byte)&255]^(c>>>8);return c>>>0}
const header=(length,signature)=>{const bytes=new Uint8Array(length);new DataView(bytes.buffer).setUint32(0,signature,true);return bytes}
export async function writeStudyZip(files,sink,isCurrent=()=>true,onProgress=()=>{}) {
  let offset=0,done=0;const directory=[]
  const write=async bytes=>{if(!isCurrent())throw Error('scope_changed');if(offset+bytes.length>=0xffffffff)throw Error('dicom_too_large');await sink.write(bytes);offset+=bytes.length}
  try{
    for await(const file of files){
      if(!/^[a-zA-Z0-9_.-]{1,100}$/.test(file.name))throw Error('invalid_dicom_path')
      const name=new TextEncoder().encode(file.name),start=offset
      const local=header(30,0x04034b50),v=new DataView(local.buffer)
      v.setUint16(4,20,true);v.setUint16(6,0x808,true);v.setUint16(12,33,true);v.setUint16(26,name.length,true)
      await write(local);await write(name)
      let checksum=0xffffffff,size=0
      for await(const bytes of file.chunks){checksum=crc(bytes,checksum);size+=bytes.length;await write(bytes)}
      if(size!==file.size)throw Error('file_changed')
      checksum=(checksum^0xffffffff)>>>0
      const descriptor=header(16,0x08074b50),d=new DataView(descriptor.buffer)
      d.setUint32(4,checksum,true);d.setUint32(8,size,true);d.setUint32(12,size,true);await write(descriptor)
      directory.push({name,start,size,checksum});onProgress(++done)
    }
    const centralStart=offset
    if(directory.length>65535)throw Error('dicom_too_large')
    for(const entry of directory){
      const central=header(46,0x02014b50),v=new DataView(central.buffer)
      v.setUint16(4,20,true);v.setUint16(6,20,true);v.setUint16(8,0x808,true);v.setUint16(14,33,true)
      v.setUint32(16,entry.checksum,true);v.setUint32(20,entry.size,true);v.setUint32(24,entry.size,true)
      v.setUint16(28,entry.name.length,true);v.setUint32(42,entry.start,true)
      await write(central);await write(entry.name)
    }
    const end=header(22,0x06054b50),v=new DataView(end.buffer)
    v.setUint16(8,directory.length,true);v.setUint16(10,directory.length,true);v.setUint32(12,offset-centralStart,true);v.setUint32(16,centralStart,true)
    await write(end);if(!isCurrent())throw Error('scope_changed');await sink.close()
  }catch(error){await sink.abort().catch(()=>{});throw error}
}
