import { Stack, StackProps, CfnOutput, RemovalPolicy, Duration } from 'aws-cdk-lib'
import { Construct } from 'constructs'
import * as kms from 'aws-cdk-lib/aws-kms'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as s3 from 'aws-cdk-lib/aws-s3'

/**
 * HU-517 · Almacenamiento S3 por entorno (respaldos y exportaciones).
 *
 * - Bucket privado con cifrado **KMS propio** (bucket key), versionado, TLS
 *   obligatorio, acceso público bloqueado y dueño único de los objetos.
 * - Ciclo de vida: los respaldos pasan a almacenamiento infrecuente a los 30 días
 *   y expiran (90 días no-prod, 365 prod); las versiones viejas, a los 30 días.
 * - Usuario IAM de alcance mínimo para el proceso de respaldos: solo escribe y lee
 *   bajo `backups/` (no borra, no lista otros prefijos, no administra el bucket).
 * - prod retiene bucket y llave si se borra el stack.
 * Los medios públicos del storefront van en R2 (Cloudflare, HU-432), no aquí.
 */
export interface StorageStackProps extends StackProps {
  envName: string
}

export const backupsRetentionDays = (envName: string) => (envName === 'prod' ? 365 : 90)

export class StorageStack extends Stack {
  readonly bucket: s3.Bucket
  constructor(scope: Construct, id: string, props: StorageStackProps) {
    super(scope, id, props)
    const { envName } = props
    const prod = envName === 'prod'

    const key = new kms.Key(this, 'BackupsKey', {
      alias: `alias/merkiai-${envName}-backups`,
      description: `Merkiai ${envName} · cifrado de respaldos S3 (HU-517)`,
      enableKeyRotation: true,
      removalPolicy: prod ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    })

    this.bucket = new s3.Bucket(this, 'Backups', {
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: key,
      bucketKeyEnabled: true,
      versioned: true,
      enforceSSL: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: prod ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      autoDeleteObjects: false,
      lifecycleRules: [{
        id: 'respaldos',
        prefix: 'backups/',
        transitions: [{ storageClass: s3.StorageClass.INFREQUENT_ACCESS, transitionAfter: Duration.days(30) }],
        expiration: Duration.days(backupsRetentionDays(envName)),
        noncurrentVersionExpiration: Duration.days(30),
        abortIncompleteMultipartUploadAfter: Duration.days(7),
      }],
    })

    const writer = new iam.User(this, 'BackupsWriter', { userName: `merkiai-${envName}-backups` })
    writer.addToPolicy(new iam.PolicyStatement({
      actions: ['s3:PutObject', 's3:GetObject'],
      resources: [this.bucket.arnForObjects('backups/*')],
    }))
    key.grant(writer, 'kms:GenerateDataKey', 'kms:Decrypt')

    new CfnOutput(this, 'BackupsBucket', { value: this.bucket.bucketName, description: 'Bucket de respaldos' })
    new CfnOutput(this, 'BackupsWriterUser', { value: writer.userName, description: 'Usuario IAM de respaldos; crear su access key a mano' })
  }
}
