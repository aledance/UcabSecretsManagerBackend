# Flujos del Backend — Cloud Secrets Manager (UCAB)

> Documento derivado de:
> - **Proyecto de Cloud — Sistema de Gestión de Secretos** (Germán Moreno y Alejandra Ferreira).
>   Diagrama C4 (Niveles 1, 2 y 3), Diagramas de Secuencia 1 y 2, y Tabla de Endpoints.
> - **Guía Maestra de Implementación Backend y Nube** (Prompt 1 a 5).
>
> Los diagramas están en **Mermaid** (se renderizan en GitHub, GitLab, VS Code y la mayoría de visores Markdown).
> El código actual del repo es un **esqueleto**; estos flujos son el contrato a implementar.

---

## 0. Mapa C4 — Nivel 3 (Componentes del backend)

El contenedor **API Backend (Node.js 22 + Express en Cloud Run)** se divide así:

```mermaid
flowchart LR
    subgraph CLIENTES["Clientes"]
        SPA["Consola Web SPA<br/>(Vue 3 · Firebase Hosting)"]
        APP["Aplicación externa<br/>(X-Service-Token)"]
    end

    subgraph BACKEND["API Backend — Cloud Run"]
        R["routes/<br/>api.routes.js"]
        AM["middlewares/<br/>auth.middleware.js"]
        RM["middlewares/<br/>rbac.middleware.js"]
        C["controllers/<br/>auth · project · secret · audit"]
        S["services/<br/>crypto.service.js<br/>audit.service.js"]
        REP["repositories/<br/>firestore.repository.js"]
    end

    KMS["Google Cloud KMS<br/>KEK: secrets-master-kek"]
    FS["Cloud Firestore<br/>users · projects · secrets/versions · audit_logs"]

    SPA -->|"HTTPS · Bearer JWT"| R
    APP -->|"HTTPS · X-Service-Token"| R
    R --> AM --> RM --> C --> S
    C --> REP
    S -->|"encrypt / decrypt DEK"| KMS
    REP -->|"SDK @google-cloud/firestore"| FS
    S -->|".add() inmutable"| FS
```

**Responsabilidad de cada capa:**

| Capa | Responsabilidad |
|---|---|
| `routes/` | Define las URLs REST (`/auth`, `/projects`, `/secrets`, `/audit`). |
| `middlewares/auth` | Valida `Authorization: Bearer <JWT>` **o** `X-Service-Token` (hash SHA-256 contra `projects.service_tokens`). |
| `middlewares/rbac` | Verifica el rol; si deniega, escribe evento `DENY` y responde `403`. |
| `controllers/` | Reciben `req`, orquestan servicios y devuelven JSON. |
| `services/crypto` | Cifrado envolvente: DEK efímera en RAM + AES-256-GCM + Cloud KMS. |
| `services/audit` | Inserta eventos inmutables (solo `.add()`) en `audit_logs`, sin datos sensibles. |
| `repositories/` | Única capa que habla con el SDK de Firestore. |

---

## 1. Ciclo de vida de una petición (pipeline común)

Aplica a **todos** los endpoints excepto `POST /api/auth/login`.

```mermaid
sequenceDiagram
    autonumber
    participant Cli as Cliente (SPA / App)
    participant R as routes
    participant AM as auth.middleware
    participant RM as rbac.middleware
    participant C as controller
    participant S as service
    participant DB as Firestore / KMS

    Cli->>R: Petición HTTPS + (Bearer JWT | X-Service-Token)
    R->>AM: Request
    AM->>AM: Verifica firma JWT o hash SHA-256 del Service Token
    alt Token inválido / expirado / revocado
        AM-->>Cli: 401 { error }
    else Token válido
        AM->>RM: req.user / req.serviceToken
        RM->>RM: Evalúa rol (Administrador, Desarrollador, Auditor, ServiceToken)
        alt Rol no permitido
            RM->>DB: audit_logs.add(status = DENY)
            RM-->>Cli: 403 { error }
        else Rol permitido
            RM->>C: Petición autorizada
            C->>S: Lógica de negocio
            S->>DB: Lectura / escritura
            DB-->>S: Resultado
            S-->>C: Datos
            C-->>Cli: 2xx JSON
        end
    end
```

---

## 2. Login — `POST /api/auth/login` (público)

RF-01 · JWT efímero para mantener **solo en RAM** del navegador.

```mermaid
sequenceDiagram
    autonumber
    participant FE as Consola Web SPA
    participant R as routes
    participant AC as auth.controller
    participant REP as firestore.repository
    participant FS as Firestore

    FE->>R: POST /api/auth/login { email, password }
    R->>AC: login(req.body)
    AC->>REP: findUserByEmail(email)
    REP->>FS: users.where(email == ...).get()
    FS-->>REP: documento user (o vacío)
    REP-->>AC: user | null

    alt Usuario no existe o inactive = false
        AC-->>FE: 401 { error: "Credenciales inválidas" }
    else Usuario existe
        AC->>AC: bcrypt.compare(password, password_hash)
        alt Contraseña incorrecta
            AC-->>FE: 401 { error: "Credenciales inválidas" }
        else Contraseña correcta
            AC->>AC: jwt.sign({ user_id, email, global_role }, JWT_SECRET, JWT_EXPIRES_IN)
            AC-->>FE: 200 { token, user: { user_id, email, global_role } }
        end
    end
```

**Respuesta exacta esperada por el frontend:**

```json
{
  "token": "eyJ...",
  "user": { "user_id": "usr_01", "email": "dev@ucab.edu.ve", "global_role": "Desarrollador" }
}
```

---

## 3. Alta de secreto con cifrado envolvente — `POST /api/projects/:projectId/secrets`

> **Diagrama de Secuencia 1 oficial** (PDF) — RF-02, RNF-01, RNF-02.
> Roles permitidos: **Administrador, Desarrollador**. Códigos: `201`, `400`, `403`.

```mermaid
sequenceDiagram
    autonumber
    participant FE as Cliente (SPA / App)
    participant R as routes
    participant AM as auth.middleware
    participant RM as rbac.middleware
    participant SC as secret.controller
    participant CS as crypto.service
    participant KMS as Cloud KMS
    participant REP as firestore.repository
    participant FS as Firestore
    participant AU as audit.service

    FE->>R: POST /api/projects/:projectId/secrets<br/>{ environment, key_name, value, ttl_timestamp? }
    R->>AM: Validar JWT / X-Service-Token
    AM-->>R: OK (req.user)
    R->>RM: ¿Admin o Dev?
    alt Rol Auditor (o no permitido)
        RM->>AU: add(SECRET_CREATE, DENY)
        AU->>FS: audit_logs.add(...)
        RM-->>FE: 403 { error }
    else Autorizado
        RM->>SC: createSecret()
        SC->>SC: Validar environment ∈ {dev, staging, prod}, key_name y value
        alt Body inválido
            SC-->>FE: 400 { error }
        else Body válido
            Note over SC,CS: Cifrado envolvente en RAM
            SC->>CS: encryptSecret(value)
            CS->>CS: DEK = randomBytes(32)  ·  IV = randomBytes(12)
            CS->>CS: AES-256-GCM(value, DEK, IV) → ciphertext, iv, auth_tag (Base64)
            CS->>KMS: encrypt(KEK, DEK)
            KMS-->>CS: encrypted_dek (Base64)
            CS->>CS: finally → DEK.fill(0) (purga RAM)
            CS-->>SC: { ciphertext, iv, auth_tag, encrypted_dek }

            SC->>REP: createSecretDoc(project_id, environment, key_name, ttl_timestamp)
            REP->>FS: secrets.add({ current_version: 1, revoked: false, ... })
            FS-->>REP: secret_id
            SC->>REP: createVersion(secret_id, 1, cifrado, created_by)
            REP->>FS: secrets/:id/versions/1.set({ ciphertext, iv, auth_tag, encrypted_dek, ... })

            SC->>AU: add(SECRET_CREATE, ALLOW)
            AU->>FS: audit_logs.add(...)
            SC-->>FE: 201 { secret_id, key_name, environment,<br/>current_version: 1, revoked: false, ttl_timestamp }
        end
    end
```

**Reglas clave del flujo:**

- El valor en claro **solo existe en RAM** del backend; nunca se persiste ni se loguea.
- La DEK se genera localmente (`crypto.randomBytes(32)`) y se **envuelve** con KMS. La KEK nunca sale de KMS.
- Se persiste el documento padre (metadatos) y la subcolección `versions/1` (criptograma).
- Si KMS o Firestore fallan, el proceso se detiene y responde error (no se crea nada a medias).
- Evento de auditoría: `SECRET_CREATE` / `ALLOW`.

---

## 4. Revelado bajo demanda y bloqueo RBAC — `POST /api/projects/:projectId/secrets/:secretId/reveal`

> **Diagrama de Secuencia 2 oficial** (PDF) — RF-03, RF-07, RF-08.
> Roles permitidos: **Administrador, Desarrollador y ServiceToken**. Códigos: `200`, `403`, `410`.

```mermaid
sequenceDiagram
    autonumber
    participant FE as Cliente (SPA / App)
    participant R as routes
    participant AM as auth.middleware
    participant RM as rbac.middleware
    participant SC as secret.controller
    participant REP as firestore.repository
    participant CS as crypto.service
    participant KMS as Cloud KMS
    participant FS as Firestore
    participant AU as audit.service

    FE->>R: POST /api/projects/:projectId/secrets/:secretId/reveal
    R->>AM: Validar JWT / X-Service-Token
    alt Token inválido
        AM-->>FE: 401 { error }
    end
    AM->>RM: req.user / req.serviceToken

    alt Rol = Auditor
        RM->>AU: add(SECRET_REVEAL, DENY)
        AU->>FS: audit_logs.add(...)
        RM-->>FE: 403 { error }
    else Admin / Dev / ServiceToken
        RM->>SC: revealSecret()
        SC->>REP: getSecret(secretId)
        REP->>FS: secrets/:secretId.get()
        FS-->>REP: metadatos (revoked, ttl_timestamp, current_version)

        alt revoked = true o TTL vencido
            SC-->>FE: 410 Gone { error }
        else Activo
            SC->>REP: getVersion(secretId, current_version)
            REP->>FS: secrets/:id/versions/:v.get()
            FS-->>REP: { ciphertext, iv, auth_tag, encrypted_dek }

            SC->>CS: decryptSecret(cipher)
            CS->>KMS: decrypt(encrypted_dek)
            KMS-->>CS: DEK en RAM
            CS->>CS: AES-256-GCM decrypt + verificar auth_tag
            CS->>CS: finally → DEK.fill(0)
            CS-->>SC: value (texto plano en RAM)

            SC->>AU: add(SECRET_REVEAL, ALLOW)
            AU->>FS: audit_logs.add(...)
            SC-->>FE: 200 { secret_id, key_name, version, value }
        end
    end
```

**Reglas clave del flujo:**

- El bloque `alt` es el **if/else del middleware RBAC**: Admin/Dev/ServiceToken → descifra y `200`; Auditor → `DENY` en Firestore y `403`.
- Secreto revocado o expirado → `410 Gone` (RF-05, RF-06).
- Cada revelado exitoso deja `SECRET_REVEAL / ALLOW`; cada intento de Auditor deja `SECRET_REVEAL / DENY`.
- El `auth_tag` garantiza integridad: si el criptograma fue alterado, el descifrado falla.

---

## 5. Listado de secretos — `GET /api/projects/:projectId/secrets?env=:env`

Roles: **Administrador, Desarrollador, Auditor**. Códigos: `200`, `400`, `403`.

```mermaid
sequenceDiagram
    autonumber
    participant FE as Consola Web SPA
    participant R as routes
    participant AM as auth.middleware
    participant RM as rbac.middleware
    participant SC as secret.controller
    participant REP as firestore.repository
    participant FS as Firestore

    FE->>R: GET /api/projects/:projectId/secrets?env=prod
    R->>AM: Validar JWT / Service Token
    AM->>RM: Usuario autenticado
    RM->>SC: Autorizado (Admin/Dev/Auditor)

    alt Falta req.query.env
        SC-->>FE: 400 { error: "Parámetro env es obligatorio" }
    else env presente
        SC->>REP: listSecrets(projectId, env)
        REP->>FS: secrets.where(project_id, environment == env).get()
        FS-->>REP: documentos
        REP-->>SC: metadatos
        SC-->>FE: 200 [ { secret_id, key_name, environment,<br/>current_version, revoked, ttl_timestamp } ]
    end
```

> **Nunca** se devuelve `ciphertext`, `iv`, `auth_tag`, `encrypted_dek` ni el valor en claro en este listado.

---

## 6. Rotación de secreto — `PUT /api/projects/:projectId/secrets/:secretId`

Roles: **Administrador, Desarrollador**. Códigos: `200`, `403`, `404`.

```mermaid
sequenceDiagram
    autonumber
    participant FE as Cliente
    participant SC as secret.controller
    participant REP as firestore.repository
    participant CS as crypto.service
    participant KMS as Cloud KMS
    participant FS as Firestore
    participant AU as audit.service

    FE->>SC: PUT .../secrets/:secretId { value, ttl_timestamp? }
    Note over SC: auth + rbac ya validaron Admin/Dev
    SC->>REP: getSecret(secretId)
    REP->>FS: secrets/:secretId.get()
    FS-->>REP: secret | null
    alt No existe
        SC-->>FE: 404 { error }
    else Existe
        SC->>CS: encryptSecret(value)
        CS->>CS: nueva DEK + nuevo IV + AES-256-GCM
        CS->>KMS: encrypt(KEK, nueva DEK)
        KMS-->>CS: encrypted_dek
        CS->>CS: DEK.fill(0)
        CS-->>SC: cifrado nuevo

        SC->>REP: createVersion(secretId, current_version + 1, cifrado)
        REP->>FS: versions/:v+1.set(...)
        SC->>REP: updateSecret(secretId, { current_version: v+1, ttl_timestamp })
        REP->>FS: secrets/:secretId.update(...)

        SC->>AU: add(SECRET_UPDATE, ALLOW)
        AU->>FS: audit_logs.add(...)
        SC-->>FE: 200 { secret_id, current_version: v+1, ... }
    end
```

> Cada rotación genera una **nueva DEK** y una **nueva versión incremental** (`v+1`). El historial anterior queda intacto.

---

## 7. Rollback a una versión anterior — `POST /api/projects/:projectId/secrets/:secretId/rollback`

Roles: **Administrador, Desarrollador**. Códigos: `200`, `400`, `403`.

```mermaid
sequenceDiagram
    autonumber
    participant FE as Cliente
    participant SC as secret.controller
    participant REP as firestore.repository
    participant FS as Firestore
    participant AU as audit.service

    FE->>SC: POST .../rollback { version_destino }
    Note over SC: auth + rbac ya validaron Admin/Dev
    SC->>REP: getVersion(secretId, version_destino)
    REP->>FS: secrets/:id/versions/:version.get()
    FS-->>REP: { ciphertext, iv, auth_tag, encrypted_dek }
    alt Versión no existe
        SC-->>FE: 400 { error }
    else Existe
        Note over SC: Se COPIA el criptograma SIN descifrar
        SC->>REP: createVersion(secretId, current_version + 1, cifrado copiado)
        REP->>FS: versions/:v+1.set(...)
        SC->>REP: updateSecret(secretId, { current_version: v+1 })
        REP->>FS: secrets/:secretId.update(...)
        SC->>AU: add(SECRET_ROLLBACK, ALLOW)
        AU->>FS: audit_logs.add(...)
        SC-->>FE: 200 { secret_id, current_version: v+1 }
    end
```

> El rollback **no descifra**: copia `ciphertext`, `iv`, `auth_tag` y `encrypted_dek` de la versión destino a una nueva versión incremental y audita `SECRET_ROLLBACK`.

---

## 8. Revocación de secreto — `PATCH /api/projects/:projectId/secrets/:secretId/revoke`

Roles: **Administrador, Desarrollador**. Códigos: `200`, `403`, `404`.

```mermaid
sequenceDiagram
    autonumber
    participant FE as Cliente
    participant SC as secret.controller
    participant REP as firestore.repository
    participant FS as Firestore
    participant AU as audit.service

    FE->>SC: PATCH .../secrets/:secretId/revoke
    Note over SC: auth + rbac ya validaron Admin/Dev
    SC->>REP: updateSecret(secretId, { revoked: true })
    REP->>FS: secrets/:secretId.update({ revoked: true })
    SC->>AU: add(SECRET_REVOKE, ALLOW)
    AU->>FS: audit_logs.add(...)
    SC-->>FE: 200 { secret_id, revoked: true }

    Note over FE,FS: Toda petición posterior a /reveal responderá 410 Gone
```

---

## 9. Historial de versiones — `GET /api/projects/:projectId/secrets/:secretId/versions`

Roles: **Administrador, Desarrollador**. Códigos: `200`, `403`, `404`.

```mermaid
sequenceDiagram
    autonumber
    participant FE as Cliente
    participant SC as secret.controller
    participant REP as firestore.repository
    participant FS as Firestore

    FE->>SC: GET .../secrets/:secretId/versions
    Note over SC: auth + rbac ya validaron Admin/Dev
    SC->>REP: listVersions(secretId)
    REP->>FS: secrets/:id/versions.orderBy(version).get()
    FS-->>REP: versiones
    SC-->>FE: 200 [ { version, created_by, created_at } ]
```

> Solo metadatos de versión (número, autor, fecha). **Sin** criptograma ni texto plano.

---

## 10. Gestión de Service Tokens

> Endpoints del PDF: `POST /api/projects/:projectId/tokens` y `DELETE /api/projects/:projectId/tokens/:tokenId`.
> El token se devuelve **una única vez**; en Firestore solo se guarda su hash SHA-256.

### 10.1 Creación — `POST /api/projects/:projectId/tokens`

Roles: **Administrador, Desarrollador**. Códigos: `201`, `403`.

```mermaid
sequenceDiagram
    autonumber
    participant FE as Cliente
    participant PC as project.controller
    participant REP as firestore.repository
    participant FS as Firestore
    participant AU as audit.service

    FE->>PC: POST /api/projects/:projectId/tokens { env }
    Note over PC: auth + rbac ya validaron Admin/Dev
    PC->>PC: token = crypto.randomBytes(32).toString('hex')
    PC->>PC: hash = sha256(token)
    PC->>REP: pushServiceToken(projectId, { token_id, token_hash_sha256, env, revoked: false })
    REP->>FS: projects/:projectId.update({ service_tokens: [...] })
    PC->>AU: add(TOKEN_CREATE, ALLOW)
    AU->>FS: audit_logs.add(...)
    PC-->>FE: 201 { token }  (única vez que se muestra)
```

### 10.2 Autenticación con el token

```mermaid
sequenceDiagram
    autonumber
    participant APP as Aplicación externa
    participant AM as auth.middleware
    participant REP as firestore.repository
    participant FS as Firestore

    APP->>AM: Petición con header X-Service-Token: <token>
    AM->>AM: hash = sha256(token)
    AM->>REP: findServiceToken(projectId, hash)
    REP->>FS: projects/:id.service_tokens
    FS-->>REP: token encontrado?
    alt No existe o revoked = true
        AM-->>APP: 401 { error }
    else Activo y env coincide
        AM->>AM: req.serviceToken = { actor_id: token_id, actor_role: "ServiceToken" }
        AM-->>APP: Continúa al rbac.middleware
    end
```

### 10.3 Revocación — `DELETE /api/projects/:projectId/tokens/:tokenId`

Roles: **Administrador, Desarrollador**. Códigos: `200`, `403`, `404`.

```mermaid
sequenceDiagram
    autonumber
    participant FE as Cliente
    participant PC as project.controller
    participant REP as firestore.repository
    participant FS as Firestore
    participant AU as audit.service

    FE->>PC: DELETE /api/projects/:projectId/tokens/:tokenId
    Note over PC: auth + rbac ya validaron Admin/Dev
    PC->>REP: revokeServiceToken(projectId, tokenId)
    REP->>FS: set service_tokens[tokenId].revoked = true
    alt Token no existe
        PC-->>FE: 404 { error }
    else Existe
        PC->>AU: add(TOKEN_REVOKE, ALLOW)
        AU->>FS: audit_logs.add(...)
        PC-->>FE: 200 { token_id, revoked: true }
    end
    Note over FE,FS: Nuevas peticiones con ese token → 401 Unauthorized
```

---

## 11. Proyectos y miembros

### 11.1 Listar proyectos — `GET /api/projects`

Roles: **Administrador, Desarrollador, Auditor**. Códigos: `200`, `401`.

```mermaid
sequenceDiagram
    autonumber
    participant FE as Cliente
    participant PC as project.controller
    participant REP as firestore.repository
    participant FS as Firestore

    FE->>PC: GET /api/projects
    Note over PC: auth + rbac ya validaron sesión
    PC->>REP: listProjectsForUser(user_id, global_role)
    REP->>FS: projects.where(members.user_id == user_id).get()
    FS-->>REP: proyectos asignados
    REP-->>PC: proyectos
    PC-->>FE: 200 [ { project_id, name, environments, members } ]
```

### 11.2 Crear proyecto — `POST /api/projects`

Rol: **Administrador**. Códigos: `201`, `400`, `403`.

```mermaid
sequenceDiagram
    autonumber
    participant FE as Cliente
    participant PC as project.controller
    participant REP as firestore.repository
    participant FS as Firestore
    participant AU as audit.service

    FE->>PC: POST /api/projects { name, environments, members? }
    Note over PC: auth + rbac ya validaron Administrador
    alt Body inválido o environments vacío
        PC-->>FE: 400 { error }
    else Válido
        PC->>REP: createProject({ name, environments, members, created_at })
        REP->>FS: projects.add(...)
        FS-->>REP: project_id
        PC->>AU: add(PROJECT_CREATE, ALLOW)
        AU->>FS: audit_logs.add(...)
        PC-->>FE: 201 { project_id, name, environments, members }
    end
```

### 11.3 Asignar rol RBAC — `PUT /api/projects/:projectId/members`

Rol: **Administrador**. Códigos: `200`, `403`, `404`.

```mermaid
sequenceDiagram
    autonumber
    participant FE as Cliente
    participant PC as project.controller
    participant REP as firestore.repository
    participant FS as Firestore
    participant AU as audit.service

    FE->>PC: PUT /api/projects/:projectId/members { user_id, role }
    Note over PC: auth + rbac ya validaron Administrador
    PC->>REP: getProject(projectId)
    REP->>FS: projects/:projectId.get()
    alt Proyecto no existe o user_id inválido
        PC-->>FE: 404 { error }
    else OK
        PC->>REP: updateMembers(projectId, { user_id: role })
        REP->>FS: projects/:projectId.update({ "members.<user_id>": role })
        PC->>AU: add(ROLE_UPDATE, ALLOW)
        AU->>FS: audit_logs.add(...)
        PC-->>FE: 200 { project_id, members }
    end
```

---

## 12. Auditoría y logout

### 12.1 Consultar bitácora — `GET /api/projects/:projectId/audit`

Roles: **Administrador, Auditor**. Códigos: `200`, `403`.

Filtros: `actor_id`, `action`, `status` (`ALLOW`/`DENY`) y rango de fechas.

```mermaid
sequenceDiagram
    autonumber
    participant FE as Consola Web SPA
    participant AC as audit.controller
    participant REP as firestore.repository
    participant FS as Firestore

    FE->>AC: GET /api/projects/:projectId/audit?actor_id=&action=&status=&from=&to=
    Note over AC: auth + rbac ya validaron Admin/Auditor
    AC->>REP: queryAuditLogs(projectId, filtros)
    REP->>FS: audit_logs.where(project_id == ...).where(filtros).orderBy(timestamp)
    FS-->>REP: eventos
    REP-->>AC: eventos
    AC-->>FE: 200 [ { timestamp, actor_id, actor_role, project_id,<br/>action, resource, status } ]
```

> Colección **append-only**: el repositorio solo usa `.add()`. Nunca `.update()` ni `.delete()`.

### 12.2 Logout — `POST /api/auth/logout`

Roles: **Administrador, Desarrollador, Auditor**. Códigos: `200`, `401`.

```mermaid
sequenceDiagram
    autonumber
    participant FE as Consola Web SPA
    participant AC as auth.controller
    participant AU as audit.service
    participant FS as Firestore

    FE->>AC: POST /api/auth/logout (Bearer JWT)
    Note over AC: auth.middleware ya validó el JWT
    AC->>AU: add(LOGOUT, ALLOW)
    AU->>FS: audit_logs.add(...)
    AC-->>FE: 200 { message: "Sesión cerrada" }
    Note over FE: El frontend purga el JWT de la RAM
```

---

## 13. Matriz endpoint → middleware → roles → códigos

| # | Método | Endpoint | Auth | Roles permitidos | Códigos |
|---|--------|----------|------|------------------|---------|
| 1 | POST | `/api/auth/login` | Público | Todos | 200, 401 |
| 2 | POST | `/api/auth/logout` | JWT | Admin, Dev, Auditor | 200, 401 |
| 3 | GET | `/api/projects` | JWT | Admin, Dev, Auditor | 200, 401 |
| 4 | POST | `/api/projects` | JWT | Administrador | 201, 400, 403 |
| 5 | PUT | `/api/projects/:projectId/members` | JWT | Administrador | 200, 403, 404 |
| 6 | POST | `/api/projects/:projectId/tokens` | JWT | Admin, Dev | 201, 403 |
| 7 | DELETE | `/api/projects/:projectId/tokens/:tokenId` | JWT | Admin, Dev | 200, 403, 404 |
| 8 | GET | `/api/projects/:projectId/secrets?env=:env` | JWT | Admin, Dev, Auditor | 200, 400, 403 |
| 9 | POST | `/api/projects/:projectId/secrets` | JWT | Admin, Dev | 201, 400, 403 |
| 10 | PUT | `/api/projects/:projectId/secrets/:secretId` | JWT | Admin, Dev | 200, 403, 404 |
| 11 | POST | `/api/projects/:projectId/secrets/:secretId/reveal` | JWT / ServiceToken | Admin, Dev, ServiceToken | 200, 403, 410 |
| 12 | GET | `/api/projects/:projectId/secrets/:secretId/versions` | JWT | Admin, Dev | 200, 403, 404 |
| 13 | POST | `/api/projects/:projectId/secrets/:secretId/rollback` | JWT | Admin, Dev | 200, 400, 403 |
| 14 | PATCH | `/api/projects/:projectId/secrets/:secretId/revoke` | JWT | Admin, Dev | 200, 403, 404 |
| 15 | GET | `/api/projects/:projectId/audit` | JWT | Admin, Auditor | 200, 403 |

---

## 14. Reglas transversales

1. **Formato único de error:** `{ "error": "Explicación clara del motivo" }` en cualquier `400`, `401`, `403`, `404`, `410`.
2. **CORS:** permitir `Content-Type`, `Authorization`, `X-Service-Token` y métodos `GET, POST, PUT, PATCH, DELETE, OPTIONS`.
3. **Nunca loguear** valores descifrados, DEKs ni tokens en claro (RNF-03).
4. **Purgar la DEK** con `.fill(0)` en un bloque `finally` (cifrado y descifrado).
5. **Auditoría inmutable:** solo `.add()` sobre `audit_logs`; sanitizar `resource` (p. ej. `prod/DB_PASSWORD`, nunca el valor).
6. **Estados de auditoría:** `ALLOW` en operaciones exitosas; `DENY` en todo rechazo RBAC.
7. **TTL:** el documento padre guarda `ttl_timestamp`; Firestore lo purga nativamente (política TTL sobre `secrets`). Un secreto vencido se trata como no disponible (`410`).
8. **`revoked: true`** bloquea de inmediato cualquier `/reveal` posterior (`410 Gone`).
9. **Service Token:** se muestra una sola vez; se persiste únicamente `token_hash_sha256`. Al revocarlo, las nuevas peticiones fallan con `401`.

---

## 15. Diferencias resueltas entre el documento y la implementación

| Tema | Documento (contrato) | Implementación |
|---|---|---|
| Rutas de tokens | `/api/projects/:projectId/tokens` (crear) y `/tokens/:tokenId` (revocar) | ✅ Implementadas en `api.routes.js`. |
| Ruta de auditoría | `/api/projects/:projectId/audit` | ✅ Implementada en `api.routes.js`. |
| Origen de la DEK | La Guía (Prompt 4) indica generarla en RAM con `crypto.randomBytes(32)` y envolverla con `KMS.encrypt`. | ✅ Se usa DEK local + wrap con KMS (envelope encryption estándar). |
| Total de endpoints | 15 | ✅ 15 endpoints + `GET /api/health`. |
| Implementación | — | ✅ `routes`, `middlewares`, `controllers`, `services`, `repositories` y `seed.js` implementados. |

---

## 16. Estado de implementación

1. `config/gcp.js` ✅ Firestore + KMS + ruta completa de la KEK.
2. `scripts/seed.js` ✅ 3 usuarios + proyecto inicial (idempotente).
3. `services/audit.service.js` ✅ helper `.add()` inmutable y síncrono.
4. `repositories/firestore.repository.js` ✅ 4 colecciones + subcolección `versions`.
5. `services/crypto.service.js` ✅ `encryptSecret` / `decryptSecret` + purga de DEK.
6. `middlewares/auth.middleware.js` + `rbac.middleware.js` ✅.
7. `controllers/*` y `routes/api.routes.js` ✅ los 15 endpoints.
8. Pruebas CP-01 a CP-12 ⏳ pendientes contra GCP o el emulador de Firestore.

> Ver `docs/ANALISIS_DIAGRAMAS.md` para el análisis descriptivo de los diagramas y la trazabilidad
> requerimiento → endpoint → archivo.
