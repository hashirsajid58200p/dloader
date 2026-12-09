// Minimal WebExtension / Chrome MV3 ambient declarations for `tsc --noEmit` (`checkJs`).
declare const __IS_FIREFOX__: boolean | undefined;
declare const __STORE_BUILD__: boolean | undefined;
declare const __BUILD_STAMP__: string | undefined;

declare namespace chrome {
  namespace storage {
    interface StorageChange {
      oldValue?: any;
      newValue?: any;
    }
    interface StorageArea {
      get(keys?: string | string[] | Record<string, any> | null): Promise<Record<string, any>>;
      set(items: Record<string, any>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    }
    const local: StorageArea;
    const session: StorageArea;
    const onChanged: {
      addListener(cb: (changes: Record<string, StorageChange>, areaName: string) => void): void;
      removeListener(cb: (changes: Record<string, StorageChange>, areaName: string) => void): void;
    };
  }

  namespace declarativeNetRequest {
    interface Rule {
      id: number;
      priority?: number;
      action: any;
      condition: any;
    }
    function getSessionRules(): Promise<Rule[]>;
    function updateSessionRules(opts: { removeRuleIds?: number[]; addRules?: Rule[] }): Promise<void>;
  }

  namespace runtime {
    const id: string;
    const lastError: { message?: string } | undefined;
    function getURL(path: string): string;
    function getContexts(filter: { contextTypes?: string[]; documentUrls?: string[] }): Promise<any[]>;
    function sendMessage(message: any, callback?: (resp: any) => void): Promise<any>;
    const onMessage: {
      addListener(cb: (msg: any, sender: any, sendResponse: (r?: any) => void) => boolean | void): void;
    };
    const onStartup: { addListener(cb: () => void): void };
    const onInstalled: { addListener(cb: (details: any) => void): void };
  }

  namespace offscreen {
    function createDocument(opts: { url: string; reasons: string[]; justification: string }): Promise<void>;
    function closeDocument(): Promise<void>;
  }

  namespace tabs {
    function query(queryInfo: Record<string, any>): Promise<Array<{ id?: number; url?: string }>>;
    function create(createProperties: { url?: string; active?: boolean }): Promise<{ id?: number; url?: string }>;
    function update(tabId: number, updateProperties: { active?: boolean }): Promise<any>;
    function get(tabId: number): Promise<{ id?: number; url?: string }>;
    function sendMessage(tabId: number, message: any): Promise<any>;
    function remove(tabIds: number | number[]): Promise<void>;
  }

  namespace webRequest {
    const onBeforeSendHeaders: {
      addListener(
        cb: (details: any) => any,
        filter: Record<string, any>,
        extraInfoSpec?: string[]
      ): void;
    };
  }

  namespace downloads {
    function download(opts: Record<string, any>): Promise<number>;
    function search(query: Record<string, any>): Promise<any[]>;
    function pause(id: number): Promise<void>;
    function resume(id: number): Promise<void>;
    function cancel(id: number): Promise<void>;
    function open(id: number): Promise<void>;
    function show(id: number): void;
  }

  namespace action {
    function setBadgeBackgroundColor(details: { color: string; tabId?: number }): Promise<void>;
    const setBadgeTextColor: ((details: { color: string; tabId?: number }) => Promise<void>) | undefined;
    function setBadgeText(details: { text: string; tabId?: number }): Promise<void>;
  }
}
