import { onUnmounted,ref } from "vue";
import { useI18n } from "./useI18n";
import { useSqlLog } from "./useSqlLog";
import { cancelSql,executeSql,type SqlOperation } from "./useSqlSources";
import type { SqlProfile } from "@/utils/sourceTree";

export function useSqlTask(profile: SqlProfile) {
  const log = useSqlLog(profile.id);
  const {i18n}=useI18n();
  const busy=ref(false);
  let current:string | undefined;
  let generation=0;
  let disposed=false;

  function cancel() {
    generation++;
    if (current) void cancelSql(current).catch(()=>undefined);
  }

  onUnmounted(()=>{ disposed=true; cancel(); });

  async function task<T>(fn:(send:(operation:SqlOperation,source?:SqlProfile)=>ReturnType<typeof executeSql>,check:()=>void)=>Promise<T>) {
    if (busy.value || disposed) return;
    busy.value=true;
    const run=++generation;
    function check() {
      if (run!==generation) throw new Error(i18n.value.sql.cancelled);
    }
    try {
      return await fn(async (operation,source=profile)=>{
        check();
        const id=crypto.randomUUID();
        current=id;
        try {
          const result=await executeSql(source,operation,id);
          check();
          return result;
        } finally {
          if (current===id) current=undefined;
        }
      },check);
    } catch (error) {
      if (!disposed) log.notify({kind:run===generation?"error":"warning",
        title:run===generation?i18n.value.sql.error:i18n.value.sql.cancelled,
        text:run===generation?String(error):undefined});
    } finally {
      busy.value=false;
    }
  }

  return {busy,task,cancel,log};
}
