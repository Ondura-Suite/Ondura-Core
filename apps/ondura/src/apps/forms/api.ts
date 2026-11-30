// Forms on the Ondura Server (`/api/v1/forms`, see Ondura-Server
// `crates/server/src/webmail/forms_api.rs`).

import { onduraApi, onduraBlob, onduraDownloadTo } from "../../lib/ondura";
import type { Form, Response, Spec } from "./model";

export function formsApi(key: string) {
  return {
    list: () => onduraApi<{ forms: Form[] }>(key, "GET", "/forms").then((r) => r.forms),
    /** Creates a form (without `id`) or saves one; the server's cleaned version. */
    save: (title: string, spec: Spec, id?: number) => onduraApi<Form>(key, "POST", "/forms", "", { id, title, spec }),
    remove: (id: number) => onduraApi(key, "POST", "/forms/delete", "", { id }),
    responses: (id: number) => onduraApi<{ form: Form; responses: Response[] }>(key, "GET", `/forms/${id}/responses`),
    /** Deletes one answer, or all of them without `response`. */
    removeResponses: (id: number, response?: number) => onduraApi(key, "POST", "/forms/responses/delete", "", { form: id, id: response }),
    /** The answers as CSV (`;` and German headers for `de`), saved at `target`. */
    csvTo: (id: number, target: string, lang: string) => onduraDownloadTo(key, `/forms/${id}/csv`, target, `lang=${encodeURIComponent(lang)}`),
    file: (id: number, token: string) => onduraBlob(key, `/forms/${id}/file/${encodeURIComponent(token)}`),
    fileTo: (id: number, token: string, target: string) => onduraDownloadTo(key, `/forms/${id}/file/${encodeURIComponent(token)}`, target),
  };
}

export type FormsApi = ReturnType<typeof formsApi>;
