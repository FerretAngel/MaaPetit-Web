# Offline smoke only, loaded after exact production runtime_adapter.install().
# Actual original image pre/post and ONNX weights; synthetic non-game scene for
# detector/terrain methods, original public screenshot for real OCR.
from dataclasses import asdict, fields, is_dataclass
import traceback, json, hashlib
import numpy as np
import cv2
from maapetit.agent import beachcombing_ai as b, coastal_ai as c, inland_ai as i
from maapetit.agent.tree_chopping import tile_ai as t, viewgen_ai as v
from maapetit.agent import local_ocr
from runtime_platform import call

h,w=720,1280
y,x=np.indices((h,w))
scene=np.stack(((x//3+y//5)%256,(x//7+y//2)%256,(x//2+y//3)%256),axis=-1).astype(np.uint8)
cv2.rectangle(scene,(180,180),(1100,560),(100,160,193),-1)
cv2.rectangle(scene,(240,270),(1040,360),(170,145,63),-1)
cv2.line(scene,(200,460),(1080,500),(245,245,245),4)
def digest(obj):
    if isinstance(obj,np.ndarray):
        return {'shape':list(obj.shape),'dtype':str(obj.dtype),'sha256':hashlib.sha256(obj.tobytes()).hexdigest(),'nonzero':int(np.count_nonzero(obj))}
    if is_dataclass(obj):return {f.name:digest(getattr(obj,f.name)) for f in fields(obj)}
    if isinstance(obj,(list,tuple)):return [digest(x) for x in obj]
    if isinstance(obj,np.generic):return obj.item()
    return obj
def model(name,factory,invoke):
    try:
        instance=factory()
        assert instance is not None and instance.ready, 'Model not ready'
        assert instance.backend=='onnxruntime', f'Unexpected backend {instance.backend}'
        result=invoke(instance)
        assert result is not None,'No result'
        print('VISUAL_RESULT '+json.dumps({'name':name,'backend':instance.backend,'result':digest(result)},ensure_ascii=False),flush=True)
    except Exception as exc:
        print('VISUAL_ERROR '+json.dumps({'name':name,'error':str(exc),'trace':traceback.format_exc()},ensure_ascii=False),flush=True)
    finally:
        if 'instance' in locals() and instance is not None:instance.close()

model('beach/det',b.BeachDetectorAI,lambda x:x.detect(scene))
model('beach/seg',b.BeachSegmenterAI,lambda x:x.segment(scene))
model('coastal/fish',c.FishDetectorAI,lambda x:x.detect(scene))
model('coastal/seg',c.CoastalSegmenterAI,lambda x:x.segment(scene))
model('coastal/reticle',c.ReticleClassifierAI,lambda x:x.classify(scene,640,360))
for version in i.INLAND_LINE_MODEL_KEYS:
    model('inland/'+version,lambda:i.get_inland_segmenter(version),lambda x:x.segment(scene))
model('tree/tile',t.ChopTileSegmenterAI,lambda x:x.segment(scene))
model('tree/viewgen',v.ChopViewGenSegmenterAI,lambda x:x.segment(scene))
try:
    frame=cv2.imread('/fixture.png',cv2.IMREAD_GRAYSCALE)
    assert frame is not None
    text=local_ocr.read_line_label(frame[19:47,49:142])
    print('VISUAL_RESULT '+json.dumps({'name':'ocr/rec','fixture':'glenn_sell_1_blackband_3star.png','crop':[49,19,93,28],'text':text},ensure_ascii=False),flush=True)
    assert text=='格连商店', 'Original local OCR did not recognize reference crop'
except Exception as e:
    print('VISUAL_ERROR '+json.dumps({'name':'ocr/rec','error':str(e),'trace':traceback.format_exc()},ensure_ascii=False),flush=True)

# Original atlas descriptors serve as a fixture for exact known-pose replay.
# This verifies SIFT construction, NPZ loading, BFMatcher and original RANSAC,
# not positive localization from a real gameplay screenshot.
from maapetit.agent.bazaar_fishing_vision import BazaarBridgeLocalizer
from maapetit.agent.coastal_pier_pose import CoastalPierLocalizer, _BevFeatures
from maapetit.agent.navigation.map_rectify import build_trapezoid_homography, transform_points
def mark_geometry(name,invoke):
    try:
        out=invoke()
        print('GEOMETRY_RESULT '+json.dumps({'name':name,'result':digest(out)},ensure_ascii=False),flush=True)
    except Exception as e:
        print('GEOMETRY_ERROR '+json.dumps({'name':name,'error':str(e),'trace':traceback.format_exc()},ensure_ascii=False),flush=True)
def bazaar():
    loc=BazaarBridgeLocalizer()
    assert loc.ready
    k=loc._keyframes[0]
    pose=loc._match_keyframe(k[2],k[3],k,min_inliers=10)
    assert pose is not None and abs(pose.x-k[1][0])<.001 and abs(pose.y-k[1][1])<.001
    assert loc.estimate_pose(np.zeros((720,1280,3),dtype=np.uint8)) is None
    return {'atlasKeyframes':len(loc._keyframes),'replayedPose':digest(pose),'blankRejected':True}
def coastal():
    loc=CoastalPierLocalizer()
    assert loc.ready
    k=loc.keyframes[0]
    pose=loc._match_keyframe(_BevFeatures(k.pts,k.desc),k,p_be=loc._atlas.p_be,min_inliers=10)
    assert pose is not None and abs(pose.x-k.x)<.001 and abs(pose.y-k.y)<.001
    assert loc.estimate_pose(np.zeros((720,1280,3),dtype=np.uint8),ocean_side='left') is None
    return {'atlasKeyframes':loc.keyframe_count,'replayedPose':digest(pose),'blankRejected':True}
def rectify():
    w,h=1024,489
    ratio=.896;center=.473*(w-1)
    m=build_trapezoid_homography(w,h,top_width_ratio=ratio,center_x_ratio=.473)
    points=transform_points([(center+(120-center)*ratio,0),(120,h-1),(center+(820-center)*ratio,0),(820,h-1)],m)
    assert abs(points[0,0]-points[1,0])<.5 and abs(points[2,0]-points[3,0])<.5
    return {'warpedPoints':points.tolist(),'maxVerticalDeviation':max(abs(float(points[0,0]-points[1,0])),abs(float(points[2,0]-points[3,0])))}
mark_geometry('bazaarAtlas',bazaar)
mark_geometry('coastalAtlas',coastal)
mark_geometry('mapRectify',rectify)
