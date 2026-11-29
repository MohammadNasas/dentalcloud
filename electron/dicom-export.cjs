const fs=require('node:fs/promises')
const path=require('node:path')
const {randomUUID}=require('node:crypto')

class DicomExport {
  constructor(choose){this.choose=choose;this.active=null}
  async open(){
    if(this.active)throw Error('export_busy')
    const target=await this.choose()
    if(!target)return{canceled:true}
    if(!path.isAbsolute(target)||path.extname(target).toLowerCase()!=='.zip')throw Error('invalid_export')
    const token=randomUUID(),temp=`${target}.${token}.partial`
    const handle=await fs.open(temp,'wx',0o600)
    this.active={token,temp,target,handle,sequence:0,size:0}
    return{token}
  }
  check(token){if(!this.active||this.active.token!==token)throw Error('invalid_export');return this.active}
  async append(token,sequence,input){
    const state=this.check(token),bytes=Buffer.from(input)
    if(sequence!==state.sequence||bytes.length>10*1024*1024||state.size+bytes.length>3*1024*1024*1024)throw Error('invalid_export')
    let offset=0
    while(offset<bytes.length){const result=await state.handle.write(bytes,offset,bytes.length-offset);if(!result.bytesWritten)throw Error('export_failed');offset+=result.bytesWritten}
    state.sequence++;state.size+=bytes.length
    return{ok:true}
  }
  async finish(token){
    const state=this.check(token)
    await state.handle.sync();await state.handle.close();state.handle=null
    await fs.rename(state.temp,state.target);this.active=null
    return{ok:true}
  }
  async abort(token){
    const state=this.check(token)
    await state.handle?.close();state.handle=null
    // Exact native-dialog-derived temporary file, never renderer-supplied paths.
    await fs.rm(state.temp,{force:true});this.active=null
    return{ok:true}
  }
}
module.exports={DicomExport}
