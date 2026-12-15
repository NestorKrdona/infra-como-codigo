# Merkiai · Infraestructura como código con AWS CDK

Este repositorio documenta cómo Merkiai (plataforma SaaS de comercio electrónico
multi-comercio) define su infraestructura de AWS **como código**, y cómo esa
infraestructura se revisa en el mismo flujo de cambios que la aplicación.

Es una copia para sustentación del módulo de infraestructura del proyecto (HU-362
y HU-517). No incluye la aplicación ni credenciales.

![Estructura del proyecto CDK](docs/img/estructura.png)

## 1. Por qué infraestructura como código

Antes, los recursos de AWS se creaban a mano desde la consola. Eso deja tres problemas:

| Problema con la consola | Cómo lo resuelve el código |
|---|---|
| Nadie sabe exactamente qué existe ni por qué | Cada recurso está en un archivo versionado, con su justificación en comentarios |
| Los ambientes divergen (pruebas ≠ producción) | Un mismo código genera los tres ambientes; solo cambia el parámetro `env` |
| Un cambio llega a producción sin revisión | El cambio pasa por pull request: pruebas, `cdk synth` y `cdk diff` antes de aprobarse |

Se eligió **AWS CDK en TypeScript** porque es el mismo lenguaje del resto del
proyecto, permite pruebas unitarias sobre la infraestructura y genera
CloudFormation (el estado lo administra AWS, sin archivos de estado propios).

## 2. Qué define

Una app CDK (`cdk/bin/app.ts`) con **tres stacks**. Los dos primeros se crean una
vez por ambiente (`-c env=test|dev|prod`), idealmente en cuentas de AWS separadas
para producción.

| Stack | Recursos | Para qué |
|---|---|---|
| `MerkiaiKmsVault-<env>` | KMS Key (rotación anual) + alias · usuario IAM con 4 permisos sobre esa llave | Cifrado de sobre de los secretos de cada comercio (vault de la consola) |
| `MerkiaiStorage-<env>` | Bucket S3 + KMS Key propia + política de bucket · usuario IAM de respaldos | Respaldos y exportaciones cifrados |
| `MerkiaiCiDiff` (una vez por cuenta) | Proveedor OIDC de GitHub + rol IAM de solo lectura | Que GitHub Actions ejecute `cdk diff` sin guardar llaves |

![Recursos sintetizados](docs/img/diagrama-recursos-cdk.png)

Recursos por stack (de `docs/templates-sintetizados/`):

| Stack | Recursos CloudFormation |
|---|---|
| MerkiaiKmsVault-test/dev/prod | 1 KMS Key · 1 Alias · 1 IAM User · 1 IAM Policy |
| MerkiaiStorage-test/dev/prod | 1 KMS Key · 1 Alias · 1 S3 Bucket · 1 Bucket Policy · 1 IAM User · 1 IAM Policy |
| MerkiaiCiDiff | 1 proveedor OIDC (recurso personalizado + función Lambda de CDK) · 2 IAM Role · 1 IAM Policy |

## 3. Decisiones de diseño y seguridad

- **Un ambiente = un parámetro.** `bin/app.ts` valida `env` (`test`, `dev` o `prod`) y
  nombra todo con él. No hay copias del código por ambiente.
- **Mínimo privilegio, sin comodines.** El usuario del vault solo puede
  `GenerateDataKey`, `Decrypt`, `Encrypt` y `DescribeKey` sobre **su** llave. El de
  respaldos solo `PutObject`/`GetObject` bajo `backups/*`: no puede borrar ni listar.
- **Producción no se pierde por error.** En `prod` las llaves y el bucket tienen
  `RemovalPolicy.RETAIN`: borrar el stack no borra los datos ni lo cifrado.
- **S3 seguro por defecto.** Cifrado con KMS propio (con *bucket key*), versionado,
  acceso público bloqueado, TLS obligatorio (política que niega `aws:SecureTransport=false`),
  dueño único de los objetos y ciclo de vida: a almacenamiento infrecuente a los 30 días
  y expiración a los 90 (no-prod) o 365 días (prod).
- **Sin secretos en el código ni en CloudFormation.** Ningún template crea *access keys*.
  Las llaves de los usuarios IAM se generan a mano una vez y viven solo en las variables
  del servicio que las usa.
- **GitHub sin llaves.** El rol de `cdk diff` se asume por OIDC y solo desde el
  repositorio indicado (`repo:<owner>/<repo>:*`); únicamente lee CloudFormation y el
  parámetro SSM de versión del bootstrap, y puede asumir el rol de *lookup* de CDK. No puede desplegar.
- **Etiquetas.** Todo recurso lleva `proyecto=merkiai` y `entorno=<env>`.

## 4. La infraestructura también se prueba

`cdk/test/stacks.test.ts` sintetiza los stacks y verifica el template resultante con
`aws-cdk-lib/assertions`. Son reglas de seguridad expresadas como pruebas:

```
✓ KEK con rotación y alias por entorno
✓ el usuario del vault no tiene permisos comodín
✓ prod retiene la llave; no-prod permite limpieza
✓ privado, cifrado con KMS, versionado y solo TLS
✓ retención por entorno en el ciclo de vida
✓ el usuario de respaldos solo escribe y lee bajo backups/ (no borra)
✓ solo lo asume el repositorio indicado por OIDC
✓ rechaza un repositorio mal escrito
Tests: 8 passed, 8 total
```

Si alguien cambia, por ejemplo, el bucket a público o agrega `s3:*`, la prueba falla
y el pull request no se puede integrar.

## 5. Revisión en el mismo flujo que la aplicación

`.github/workflows/infra.yml`:

1. **En cada pull request y cada push a `main`** (job «Infra · CDK synth y pruebas»):
   instala dependencias, revisa tipos, corre las 8 pruebas y sintetiza los tres
   ambientes. Publica los templates como artefacto.
2. **`cdk diff` en el pull request** (si existe la variable `AWS_CDK_DIFF_ROLE_ARN`):
   asume el rol de solo lectura y comenta en el PR qué cambiaría en AWS.
3. **Deriva semanal**: los lunes compara producción con el código (`cdk diff --fail`);
   si alguien cambió algo a mano en la consola, el job falla y lo avisa.

![Flujo de entrega](docs/img/flujo-ci-cd.png)

## 6. Cómo usarlo

Requisitos: Node 20+, AWS CLI con un perfil por cuenta/ambiente.

```bash
cd cdk
npm ci
npm test                                   # pruebas de los stacks
npx cdk synth -c env=test                  # genera CloudFormation (no requiere AWS)
npx cdk ls -c env=test                     # MerkiaiKmsVault-test, MerkiaiStorage-test
```

Desplegar (con credenciales del ambiente):

```bash
AWS_PROFILE=<perfil-test> npx cdk bootstrap                       # una vez por cuenta/región
AWS_PROFILE=<perfil-test> npx cdk diff   -c env=test               # revisar antes
AWS_PROFILE=<perfil-test> npx cdk deploy -c env=test MerkiaiKmsVault-test MerkiaiStorage-test

AWS_PROFILE=<perfil-prod> npx cdk deploy -c env=prod MerkiaiKmsVault-prod MerkiaiStorage-prod

# rol de solo lectura para cdk diff (una vez por cuenta)
AWS_PROFILE=<perfil-prod> npx cdk deploy -c env=prod -c githubRepo=<owner>/<repo> MerkiaiCiDiff
# si la cuenta ya tiene el proveedor OIDC de GitHub: agrega -c createOidcProvider=false
```

Después del despliegue, la salida `CdkDiffRoleArn` va en la variable del repositorio
`AWS_CDK_DIFF_ROLE_ARN` (y `AWS_REGION`). Las llaves de los usuarios IAM se crean a mano
(`aws iam create-access-key --user-name merkiai-<env>-vault` o `merkiai-<env>-backups`)
y se guardan solo en las variables del servicio que las usa.

## 7. Contenido

```
cdk/
  bin/app.ts                  app: un juego de stacks por ambiente
  lib/kms-vault-stack.ts      KMS + IAM del vault
  lib/storage-stack.ts        S3 de respaldos
  lib/ci-diff-stack.ts        OIDC + rol de solo lectura para cdk diff
  test/stacks.test.ts         pruebas de aserción sobre los templates
.github/workflows/infra.yml   pruebas + synth en cada PR, diff y deriva
docs/
  img/                        diagramas y estructura
  templates-sintetizados/     CloudFormation generado (test, dev, prod, CiDiff)
  resultado-pruebas.txt       salida de las pruebas
```

## 8. Alcance

Incluido: stacks por ambiente para KMS, IAM y S3; `cdk synth` y `cdk diff` en cada pull
request; pruebas de la infraestructura y detección de deriva.

No incluido (fuera de alcance del trabajo): Cloudflare como código, migración del
cómputo a contenedores y la segunda celda de base de datos (solo diseñada).
