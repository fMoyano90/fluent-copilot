import { invoke } from "@tauri-apps/api/core";
import { Check, Trash2, UserRound, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const template = `# Mi perfil

## Profesión, rol actual y años de experiencia

## Stack y nivel de dominio

## Experiencia, proyectos y responsabilidades

## Logros y desafíos: situación, acción y resultado

## Formación, certificaciones e idiomas

## Puesto que busco y motivación

## Ciudad, zona horaria y disponibilidad

## Intereses y proyectos personales
`;

export function ProfileEditor({
  enabled,
  saved,
  close,
}: {
  enabled: boolean;
  saved: (active: boolean, message: string) => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [original, setOriginal] = useState<string | null>();
  const [text, edit] = useState("");
  const [active, setActive] = useState(enabled);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
    invoke<unknown>("read_profile")
      .then((data) => {
        if (data !== null && typeof data !== "string") throw new Error();
        setOriginal(data);
        edit(data ?? template);
      })
      .catch(() =>
        fail("No se pudo leer profile.md. Verifica que sea texto UTF-8 de hasta 8192 caracteres."),
      );
  }, []);
  const count = [...text].length;
  const valid = count <= 8192 && text.trim() && text.trim() !== template.trim();
  async function commit(remove: boolean) {
    if (busy || original === undefined || (!remove && !valid)) return;
    if (remove && !window.confirm("¿Eliminar profile.md de este Mac?")) return;
    setBusy(true);
    fail("");
    try {
      if (remove) await invoke("delete_profile", { original });
      else if (text !== original) await invoke("save_profile", { original, text });
      saved(
        !remove && active,
        remove
          ? "Perfil eliminado"
          : active
            ? "Perfil activo para sugerencias"
            : "Perfil guardado · uso desactivado",
      );
      close();
    } catch (e) {
      fail(
        e === "El archivo cambió fuera de la app. Vuelve a abrir Mi perfil."
          ? e
          : "No se pudo actualizar profile.md. Revisa los permisos del archivo.",
      );
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="profile"
      aria-labelledby="profile-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="row">
        <UserRound />
        <h2 id="profile-title" className="grow">
          Mi perfil
        </h2>
        <button type="button" title="Cerrar sin guardar" disabled={busy} onClick={close}>
          <X />
        </button>
      </div>
      <p>Escribe en español o inglés. Puedes adaptar la plantilla o pegar tu CV en Markdown.</p>
      <p>
        <code>~/Library/Application Support/local.fluentcopilot.desktop/profile.md</code>
      </p>
      {original !== undefined ? (
        <>
          <textarea
            aria-label="Perfil en Markdown"
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            value={text}
            onChange={(event) => edit(event.currentTarget.value)}
          />
          <label className="row">
            <input
              type="checkbox"
              checked={active}
              disabled={busy}
              onChange={(event) => setActive(event.currentTarget.checked)}
            />
            Usar mi perfil para sugerir respuestas
          </label>
          <p>
            El archivo se guarda como texto en este Mac. Si activas esta opción, OpenAI recibirá el
            archivo completo con cada sugerencia, incluso al añadir contexto. No se usa para
            traducir.
          </p>
          <div className="row profile-actions">
            <small className="grow" role={count > 8192 ? "alert" : "status"}>
              {count} / 8192 caracteres
            </small>
            {original !== null && (
              <button type="button" disabled={busy} onClick={() => commit(true)}>
                <Trash2 /> Eliminar perfil
              </button>
            )}
            <button
              type="button"
              className="primary"
              disabled={!valid || busy}
              onClick={() => commit(false)}
            >
              <Check /> Guardar perfil
            </button>
          </div>
        </>
      ) : (
        !error && <p role="status">Leyendo profile.md…</p>
      )}
      {error && <p role="alert">{error}</p>}
      {enabled && (!valid || error) && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            saved(false, "Uso del perfil desactivado");
            close();
          }}
        >
          Desactivar perfil sin modificar el archivo
        </button>
      )}
    </dialog>
  );
}
