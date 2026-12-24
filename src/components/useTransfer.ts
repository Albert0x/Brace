import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { cancel, pick, transfer, type Progress, type Task } from "./remoteTasks";
import { askConfirm } from "./confirm";

export function useTransfer(id: string, target: string, dir: string, enabled: boolean, zh: boolean, refresh: () => Promise<void>) {
  const [progress, setProgress] = useState<Progress>();
  const [failed, setFailed] = useState<Task[]>([]);
  const [message, setMessage] = useState("");
  const current = useRef("");
  const stopped = useRef(false);
  const stop = useCallback(() => {
    stopped.current = true;
    if (current.current) void cancel(current.current).catch(e => setMessage(String(e)));
  }, []);
  useEffect(() => stop, [stop]);
  const send = useCallback(async (tasks: Task[]) => {
    if (!tasks.length || current.current) return;
    stopped.current = false;
    setFailed([]);setMessage("");
    try {
      for (let i = 0; i < tasks.length; i++) {
        const task = tasks[i];
        const job = crypto.randomUUID();
        current.current = job;
        setProgress({done:0,total:0,name:task.remote});
        try {
          await transfer(id,job,task,p => { if (current.current === job) setProgress(p); });
          if (stopped.current && i+1 < tasks.length) {setFailed(tasks.slice(i+1));break;}
        } catch (e) {
          setFailed(tasks.slice(i));
          setMessage(String(e)==="cancelled" ? (zh?"已取消":"Cancelled") : String(e));
          return;
        }
      }
      if (stopped.current) setMessage(zh?"已取消":"Cancelled");
      if (!stopped.current) setMessage(zh ? "传输完成" : "Transfer complete");
    } finally {
      current.current = "";
      setProgress(undefined);
      if (tasks[0].direction === "upload") await refresh();
    }
  }, [id, refresh, zh]);

  const upload = useCallback(async (paths: string[]) => {
    const tasks = paths.map(local => ({
      direction:"upload" as const,local,remote:(dir === "/" ? "" : dir)+"/"+local.split(/[\\/]/).pop(),
    }));
    if (await askConfirm({
      title: zh ? `上传到 ${target}？` : `Upload to ${target}?`,
      body: tasks.map(t=>t.local+" → "+t.remote).join("\n")+"\n\n"+(zh ? "文件夹会连同隐藏文件一起上传。" : "Folders are uploaded with their hidden files."),
      action: zh ? "上传" : "Upload",
    })) await send(tasks);
  }, [dir,send,target,zh]);

  useEffect(() => {
    if (!enabled || !("__TAURI_INTERNALS__" in window)) return;
    let disposed=false;
    const listener=getCurrentWebview().onDragDropEvent(({payload})=>{
      if (disposed || payload.type!=="drop") return;
      const el=document.elementFromPoint(payload.position.x/window.devicePixelRatio,payload.position.y/window.devicePixelRatio);
      if (el?.closest(".rf")) void upload(payload.paths);
    });
    return ()=>{disposed=true;void listener.then(unlisten=>unlisten()).catch(console.error);};
  },[enabled,upload]);

  return {
    progress, message, stop, retry: failed.length ? ()=>send(failed) : undefined,
    choose: async (folder:boolean,remote?:string)=>{
      try {
        const local=await pick(folder);
        if (!local) return;
        if (remote) await send([{direction:"download",local,remote}]);
        else upload([local]);
      }catch(e){setMessage(String(e));}
    },
  };
}
