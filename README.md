# RIMAC Backend 🚀

Backend serverless en **AWS** que expone una API REST para obtener información fusionada de planetas, almacenar datos y consultar historial.  
Desarrollado con **Node.js 20 (TypeScript)**, **AWS Lambda**, **API Gateway** y **DynamoDB**.

---

## 📂 Arquitectura

- **AWS Lambda** → Lógica de negocio.
- **API Gateway** → Exposición de endpoints HTTP.
- **DynamoDB**  
  - Tabla `data`: Historial y registros.
  - Tabla `cache`: Respuestas cacheadas con TTL.
- **S3** → Almacenamiento del código para despliegue.
- **CloudFormation** → Provisionamiento de infraestructura.
- **Serverless Framework** → Gestión del despliegue.

---

## 📜 Endpoints

| Método | Ruta             | Descripción |
|--------|------------------|-------------|
| GET    | `/api/fusionados` | Retorna datos combinados de SWAPI y Open-Meteo, con caché en DynamoDB. |
| POST   | `/api/almacenar` | Guarda datos en DynamoDB. |
| GET    | `/api/historial` | Obtiene registros almacenados. |

### Ejemplos
#### 1️⃣ Fusionados (cache/live)
```bash
GET https://<api-id>.execute-api.us-east-2.amazonaws.com/prod/api/fusionados?planet=Tatooine


POST https://<api-id>.execute-api.us-east-2.amazonaws.com/prod/api/almacenar
Content-Type: application/json

{
  "planet": "Tatooine",
  "data": {
    "visitas": 5,
    "ultima": "2025-08-11T10:00:00Z"
  }
}


GET https://<api-id>.execute-api.us-east-2.amazonaws.com/prod/api/historial?limit=5


Requisitos
Node.js ≥ 20

AWS CLI configurado con credenciales

Serverless Framework (npm install -g serverless)

Cuenta AWS con permisos para:

Lambda

API Gateway

DynamoDB

IAM

S3

npm install
npm run build
zip -r backend.zip dist package.json
aws s3 mb s3://mi-bucket-rimac
aws s3 cp backend.zip s3://mi-bucket-rimac/backend/releases/backend-001.zip
aws cloudformation deploy \
  --stack-name RIMAC \
  --template-file rimac.yaml \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides \
      UseInlineCode=false \
      CodeS3Bucket=mi-bucket-rimac \
      CodeS3Key=backend/releases/backend-001.zip \
      StageName=prod \
      AllowedOrigins="*" \
      CacheTTLMinutes=30
npx serverless offline
