# Análisis descriptivo de diagramas — Cloud Native Secrets Manager

> **Proyecto:** Sistema de Gestión de Secretos (UCAB — Computación en la Nube).
> **Equipo:** Germán Moreno (Frontend) y Alejandra Ferreira (Backend e Infraestructura GCP).
> **Objetivo de este documento:** traducir la arquitectura a un formato estructurado y semántico
> (apto para agentes de IA/LLM) y dejar trazabilidad entre **diagrama → requerimiento → código**.
>
> Los diagramas usan **Mermaid** y se renderizan en GitHub, GitLab, VS Code y la mayoría de visores Markdown.

---

## 1. Modelo de actores y roles (RBAC)

El sistema autoriza mediante **Control de Acceso Basado en Roles**, con un rol global por usuario
(`users.global_role`) y un rol granular por proyecto (`projects.members[user_id]`).

| Actor | Rol global | Puede | No puede |
|---|---|---|---|
| **Administrador** | `Administrador` | Gobernar la plataforma: crear proyectos, asignar roles, emitir/revocar Service Tokens, listar y revelar secretos. | — |
| **Desarrollador** | `Desarrollador` | Crear secretos, rotar, versionar/restaurar, listar y revelar secretos de sus proyectos. | Crear proyectos ni asignar roles. |
| **Auditor** | `Auditor` | Consultar la bitácora (`audit_logs`) y los metadatos de secretos de sus proyectos. | Revelar/descifrar secretos, crear, rotar, restaurar o revocar. |
| **Service Token** | `ServiceToken` | Autenticarse por `X-Service-Token` y **revelar** secretos del entorno al que fue emitido. | Cualquier operación de gestión (crear, editar, revocar, auditar). |

### Regla de rol efectivo (implementada)

1. Si la petición usa `X-Service-Token` → rol `ServiceToken`.
2. Si el usuario es **Administrador global** → `Administrador` en cualquier proyecto.
3. Si no, se usa `projects.members[user_id]`; **si no es miembro, no tiene acceso al proyecto**.
4. En rutas sin `:projectId` (p. ej. `GET /api/projects`) se usa el rol global del JWT.

> **Nota de interpretación:** el texto de arquitectura dice que el Auditor “solo” consulta bitácoras,
> pero la **tabla de endpoints del PDF** le permite `GET .../secrets` (solo metadatos, sin valores).
> La implementación respeta la tabla de endpoints y **bloquea estrictamente `reveal`** para Auditor.

---

## 2. Inventario de diagramas necesarios

| # | Diagrama | Nivel / tipo | Elementos principales | Fuente |
|---|---|---|---|---|
| 1 | Casos de uso | UML | 3 actores + Service Token; casos por rol | PDF, sección “Casos de Usos” |
| 2 | C4 Nivel 1 — Contexto | C4 | Plataforma, actores, sistemas externos | PDF, “Diagrama de Arquitectura C4” |
| 3 | C4 Nivel 2 — Contenedores | C4 | SPA, API Cloud Run, Firestore, Cloud KMS, Firebase Hosting | PDF, “Diagrama de Arquitectura C4” |
| 4 | C4 Nivel 3 — Componentes | C4 | `routes`, `middlewares`, `controllers`, `services`, `repositories` | PDF, “caja naranja `src`” |
| 5 | Secuencia 1 — Alta de secreto | UML | Cifrado envolvente en RAM + KMS + Firestore | PDF, “Diagrama 1” |
| 6 | Secuencia 2 — Revelado + RBAC | UML | `alt` por rol, DENY, 403, 410 | PDF, “Diagrama 2” |
| 7 | Modelo de datos | ER / NoSQL | `users`, `projects`, `secrets/versions`, `audit_logs` | PDF, “Diseño de Datos” |
| 8 | Despliegue | UML | Firebase Hosting, Cloud Run, Firestore, KMS, IAM | PDF, stack + guía GCP |

---

## 3. C4 Nivel 1 — Contexto

```mermaid
flowchart LR
    Admin(["Administrador"])
    Dev(["Desarrollador"])
    Auditor(["Auditor"])
    ExtApp(["Aplicación externa"])

    Platform["Cloud Native Secrets Manager<br/>(Consola Web + API REST)"]

    Admin --> Platform
    Dev --> Platform
    Auditor --> Platform
    ExtApp -->|"X-Service-Token"| Platform

    Platform -->|"custodia KEK"| KMS["Google Cloud KMS"]
    Platform -->|"persistencia NoSQL"| FS[("Cloud Firestore")]
```

**Descripción:** la plataforma centraliza almacenamiento cifrado, ciclo de vida, RBAC y auditoría.
Los humanos usan la consola web con JWT; las aplicaciones consumen la API con Service Tokens.

---

## 4. C4 Nivel 2 — Contenedores

```mermaid
flowchart LR
    subgraph Usuarios["Usuarios"]
        Admin(["Administrador"])
        Dev(["Desarrollador"])
        Auditor(["Auditor"])
    end
    ExtApp(["Aplicación externa"])

    subgraph GCP["Google Cloud Platform"]
        SPA["Consola Web SPA<br/>Vue 3 + Vite + Tailwind<br/>Firebase Hosting"]
        API["API Backend<br/>Node.js 22 + Express<br/>Cloud Run (stateless)"]
        KMS["Cloud KMS<br/>KEK: secrets-master-kek"]
        FS[("Cloud Firestore<br/>Native Mode")]
    end

    Admin --> SPA
    Dev --> SPA
    Auditor --> SPA
    ExtApp -->|"HTTPS + X-Service-Token"| API
    SPA -->|"HTTPS + Bearer JWT"| API
    API -->|"TLS"| KMS
    API -->|"SDK Firestore"| FS
```

**Contenedores:**

- **Consola Web SPA:** estado volátil en RAM (JWT y secretos revelados), sin `localStorage`.
- **API Backend:** único punto de contacto con GCP; valida JWT/Service Token, aplica RBAC y sanitiza salidas.
- **Cloud KMS:** custodia la KEK; nunca entrega la llave maestra al backend.
- **Cloud Firestore:** metadatos, criptogramas por versión y bitácora append-only con TTL nativo.

---

## 5. C4 Nivel 3 — Componentes del backend

```mermaid
flowchart LR
    subgraph API["API Backend — src/"]
        R["routes/<br/>api.routes.js"]
        AM["middlewares/<br/>auth.middleware.js"]
        RM["middlewares/<br/>rbac.middleware.js"]
        C["controllers/<br/>auth · project · secret · audit"]
        S["services/<br/>crypto.service.js · audit.service.js"]
        REP["repositories/<br/>firestore.repository.js"]
    end

    KMS["Cloud KMS"]
    FS[("Firestore")]

    R --> AM --> RM --> C --> S
    C --> REP
    S -->|"encrypt/decrypt DEK"| KMS
    REP -->|"lecturas/escrituras"| FS
    S -->|".add() inmutable"| FS
```

| Componente | Responsabilidad | Archivo |
|---|---|---|
| `routes` | Declara los 15 endpoints y encadena auth + RBAC + controlador | `src/routes/api.routes.js` |
| `auth.middleware` | Valida `Bearer JWT` o `X-Service-Token` (SHA-256, revocación, entorno) | `src/middlewares/auth.middleware.js` |
| `rbac.middleware` | Resuelve rol efectivo; deniega con `DENY` + `403` | `src/middlewares/rbac.middleware.js` |
| `controllers` | Orquestan servicios y devuelven JSON uniforme | `src/controllers/*.js` |
| `crypto.service` | Envelope encryption AES-256-GCM + KMS + purga de DEK | `src/services/crypto.service.js` |
| `audit.service` | Inserta eventos inmutables antes de responder | `src/services/audit.service.js` |
| `repositories` | Única capa que usa el SDK de Firestore | `src/repositories/firestore.repository.js` |

---

## 6. Diagrama de casos de uso

```mermaid
flowchart LR
    Admin(["Administrador"])
    Dev(["Desarrollador"])
    Auditor(["Auditor"])
    Token(["Service Token"])

    subgraph Sistema["Secrets Manager"]
        UC1["Iniciar / cerrar sesión"]
        UC2["Crear proyecto y entornos"]
        UC3["Asignar roles (members)"]
        UC4["Emitir / revocar Service Token"]
        UC5["Listar metadatos de secretos"]
        UC6["Crear / rotar secreto"]
        UC7["Restaurar versión (rollback)"]
        UC8["Revocar secreto"]
        UC9["Revelar secreto"]
        UC10["Consultar auditoría"]
    end

    Admin --> UC1 & UC2 & UC3 & UC4 & UC5 & UC6 & UC7 & UC8 & UC9 & UC10
    Dev --> UC1 & UC5 & UC6 & UC7 & UC8 & UC9
    Auditor --> UC1 & UC5 & UC10
    Token -->|"solo su entorno"| UC9
```

---

## 7. Secuencia 1 — Alta de secreto con cifrado envolvente

**Objetivo:** persistir solo el criptograma; el valor en claro vive únicamente en RAM.
**Requerimientos:** RF-02, RF-03, RNF-01, RNF-02. **Códigos:** `201`, `400`, `403`.

```mermaid
sequenceDiagram
    autonumber
    participant FE as Cliente
    participant API as API Backend
    participant KMS as Cloud KMS
    participant FS as Firestore
    participant AU as audit_logs

    FE->>API: POST /projects/:id/secrets {environment, key_name, value, ttl?}
    API->>API: auth.middleware valida JWT / Service Token
    API->>API: rbac.middleware exige Admin/Dev
    API->>API: DEK = randomBytes(32); IV = randomBytes(12)
    API->>API: AES-256-GCM(value, DEK, IV) -> ciphertext, iv, auth_tag
    API->>KMS: encrypt(KEK, DEK)
    KMS-->>API: encrypted_dek
    API->>API: finally DEK.fill(0)
    API->>FS: batch.set(secrets/:id) + versions/1
    API->>AU: .add(SECRET_CREATE, ALLOW)
    API-->>FE: 201 {secret_id, key_name, current_version:1, ...}
```

**Invariantes:** la KEK no sale de KMS; la DEK se purga en `finally`; no se persiste texto plano;
si KMS o Firestore fallan, no se devuelve éxito.

---

## 8. Secuencia 2 — Revelado bajo demanda y bloqueo RBAC

**Objetivo:** descifrar solo bajo demanda y dejar evidencia ALLOW/DENY.
**Requerimientos:** RF-03, RF-05, RF-07, RF-08. **Códigos:** `200`, `403`, `410`.

```mermaid
sequenceDiagram
    autonumber
    participant FE as Cliente
    participant API as API Backend
    participant KMS as Cloud KMS
    participant FS as Firestore
    participant AU as audit_logs

    FE->>API: POST /projects/:id/secrets/:secretId/reveal
    API->>API: auth.middleware valida JWT / Service Token
    alt Rol = Auditor
        API->>AU: .add(SECRET_REVEAL, DENY)
        API-->>FE: 403 {error}
    else Admin / Dev / ServiceToken
        API->>FS: get(secrets/:secretId)
        alt revoked = true o TTL vencido
            API-->>FE: 410 Gone
        else Activo
            API->>FS: get(versions/current_version)
            API->>KMS: decrypt(encrypted_dek)
            KMS-->>API: DEK
            API->>API: AES-256-GCM decrypt + verify auth_tag; finally DEK.fill(0)
            API->>AU: .add(SECRET_REVEAL, ALLOW)
            API-->>FE: 200 {secret_id, key_name, version, value}
        end
    end
```

**Invariantes:** el `alt` es el `if/else` del RBAC; todo rechazo RBAC deja `DENY`; todo revelado
exitoso deja `ALLOW`; la escritura de auditoría se espera antes de responder.

---

## 9. Modelo de datos (Cloud Firestore)

```mermaid
erDiagram
    USERS {
        string user_id PK
        string email
        string password_hash
        string global_role
        boolean active
        timestamp created_at
    }
    PROJECTS {
        string project_id PK
        string name
        array environments
        map members
        array service_tokens
        timestamp created_at
    }
    SECRETS {
        string secret_id PK
        string project_id FK
        string environment
        string key_name
        number current_version
        boolean revoked
        timestamp ttl_timestamp
        string created_by
        timestamp created_at
    }
    VERSIONS {
        number version PK
        string ciphertext
        string iv
        string auth_tag
        string encrypted_dek
        string created_by
        timestamp created_at
    }
    AUDIT_LOGS {
        string log_id PK
        timestamp timestamp
        string actor_id
        string actor_role
        string project_id
        string action
        string resource
        string status
    }

    PROJECTS ||--o{ SECRETS : "contiene"
    SECRETS ||--o{ VERSIONS : "subcolección versions"
    USERS ||--o{ AUDIT_LOGS : "genera"
    PROJECTS ||--o{ AUDIT_LOGS : "registra"
```

**Notas de esquema:**

- `members` es un mapa `{ user_id: rol }`; `service_tokens` guarda solo `token_hash_sha256`.
- `secrets/{secret_id}/versions/{version}` separa criptogramas del documento padre.
- `audit_logs` es **append-only**; el repositorio solo lee y `audit.service` solo usa `.add()`.
- `ttl_timestamp` habilita la política TTL nativa de Firestore.

---

## 10. Diagrama de despliegue

```mermaid
flowchart LR
    Browser["Navegador<br/>SPA Vue 3"]
    ExtApp["Aplicación externa"]
    Hosting["Firebase Hosting<br/>(HTTPS + CDN)"]
    Run["Cloud Run<br/>secrets-manager-api"]
    FS[("Cloud Firestore<br/>us-central1")]
    KMS["Cloud KMS<br/>secrets-keyring / secrets-master-kek"]
    IAM["Cloud IAM<br/>Service Account"]

    Browser --> Hosting
    Browser -->|"HTTPS / JWT"| Run
    ExtApp -->|"HTTPS / X-Service-Token"| Run
    Run --> FS
    Run --> KMS
    IAM -.->|"roles/cloudkms.cryptoKeyEncrypterDecrypter<br/>roles/datastore.user"| Run
```

---

## 11. Invariantes de seguridad → implementación

| Invariante | Cómo se cumple | Archivo |
|---|---|---|
| **Zero Local Storage** (cliente) | La API solo devuelve el JWT en el body; no emite cookies. El frontend lo mantiene en RAM. | `auth.controller.js` |
| **Limpieza activa de portapapeles** (cliente) | Responsabilidad del frontend (`services/`), no del backend. | Frontend |
| **Auditoría síncrona antes de responder** | `await logEvent(...)` antes de cada `res.json`; `logDenySafely` en rechazos. | `audit.service.js`, controladores, middlewares |
| **Bitácora inmutable** | Solo `.add()` sobre `audit_logs`; no hay `update`/`delete`. | `audit.service.js` |
| **Envelope encryption** | DEK local + AES-256-GCM + `KMS.encrypt` para envolver la DEK. | `crypto.service.js` |
| **Purga de DEK en RAM** | `dek.fill(0)` en bloque `finally` (cifrado y descifrado). | `crypto.service.js` |
| **Nunca loguear secretos** | `resource` se sanitiza y nunca recibe el valor; errores cripto se registran sin datos. | `audit.service.js`, `secret.controller.js` |
| **RBAC por proyecto** | Rol efectivo = `members[user_id]`; Admin global omite; sin membresía → 403. | `rbac.middleware.js` |
| **Service Token seguro** | 32 bytes aleatorios; se guarda solo SHA-256; comparación en tiempo constante; revocación → 401. | `crypto.service.js`, `auth.middleware.js` |
| **TTL** | `ttl_timestamp` en el documento padre + verificación explícita → 410. | `secret.controller.js` |
| **Revocación inmediata** | `revoked = true` bloquea `/reveal` con 410. | `secret.controller.js` |
| **CORS restringido** | Orígenes configurables + headers `Authorization`, `X-Service-Token`. | `app.js` |
| **Errores uniformes** | Respuesta `{ "error": "..." }` para 4xx/5xx. | `app.js` |

---

## 12. Trazabilidad requerimiento → endpoint → código

| RF | Requerimiento | Endpoints | Archivos |
|---|---|---|---|
| RF-01 | Login JWT / Service Tokens | `POST /auth/login`, `POST /auth/logout` | `auth.controller.js`, `auth.middleware.js` |
| RF-02 | Proyectos y entornos aislados | `GET/POST /projects` | `project.controller.js` |
| RF-03 | Cifrado envolvente antes de persistir | `POST/PUT /projects/:id/secrets` | `crypto.service.js`, `secret.controller.js` |
| RF-04 | Versionado incremental y rollback | `GET .../versions`, `POST .../rollback` | `secret.controller.js`, `firestore.repository.js` |
| RF-05 | Enmascarado y revelado bajo demanda | `POST .../reveal`, `PATCH .../revoke` | `secret.controller.js` |
| RF-06 | TTL y purga automática | `POST/PUT .../secrets` (`ttl_timestamp`) | `secret.controller.js` + política TTL Firestore |
| RF-07 | RBAC por rol en cada petición | Todos los endpoints | `rbac.middleware.js` |
| RF-08 | Auditoría inmutable y filtrable | `GET /projects/:id/audit` | `audit.service.js`, `audit.controller.js` |

---

## 13. Decisiones de implementación (y ambigüedades resueltas)

1. **DEK:** la Guía Maestra manda generarla en RAM (`randomBytes(32)`) y envolverla con `KMS.encrypt`
   (envelope encryption estándar). El PDF de casos de prueba dice “solicita la DEK a Cloud KMS”.
   Se implementó la **Guía + estándar** (DEK local + wrap).
2. **Rutas de tokens:** se usan las de la tabla del PDF: `/projects/:projectId/tokens` y
   `/projects/:projectId/tokens/:tokenId` (el `TODO` inicial las ubicaba mal dentro de `/secrets`).
3. **Ruta de auditoría:** `/projects/:projectId/audit` (no `/api/audit/logs`).
4. **Duplicados:** se rechaza con `400` (no `409`) para respetar los códigos del contrato.
5. **Auditor:** puede listar metadatos (`GET .../secrets`) según la tabla de endpoints, pero
   **nunca** revelar; `reveal` devuelve `403` y deja `DENY`.
6. **Service Token:** además de estar activo, solo revela secretos del `env` para el que fue emitido.
7. **Consultas Firestore:** se filtran en memoria por `project_id` para evitar depender de índices
   compuestos en la defensa académica.
8. **Auditoría de login fallido:** se registra `LOGIN/DENY` sin almacenar la contraseña.

---

## 14. Estado de implementación

| Elemento | Estado |
|---|---|
| `config/gcp.js` (Firestore + KMS + ruta KEK) | ✅ |
| `scripts/seed.js` (3 usuarios + proyecto, idempotente) | ✅ |
| `services/crypto.service.js` (envelope encryption + purga DEK) | ✅ |
| `services/audit.service.js` (append-only, síncrono) | ✅ |
| `repositories/firestore.repository.js` | ✅ |
| `middlewares/auth.middleware.js` (JWT + Service Token) | ✅ |
| `middlewares/rbac.middleware.js` (+ DENY) | ✅ |
| `controllers/*` (auth, project, secret, audit) | ✅ |
| `routes/api.routes.js` (15 endpoints) | ✅ |
| `app.js` (CORS, JSON, 404, errores uniformes) | ✅ |
| Pruebas CP-01 a CP-12 | ⏳ pendientes contra GCP/emulador |

> Ver también `docs/FLUJOS_BACKEND.md` para el detalle paso a paso de cada flujo.
